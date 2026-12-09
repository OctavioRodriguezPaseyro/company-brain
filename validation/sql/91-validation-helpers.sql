-- Validation implementations of the design pseudocode. These exist only to
-- exercise the contracts against real PostgreSQL; they are not application code.

CREATE OR REPLACE FUNCTION fn_test_hash(p text) RETURNS text AS $$
  SELECT encode(digest(convert_to(p,'UTF8'),'sha256'),'hex');
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION fn_alias_key(p text) RETURNS text AS $$
  SELECT encode(digest(convert_to(lower(btrim(p)),'UTF8'),'sha256'),'hex');
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION resolve_alias(
  p_org uuid, p_ws uuid, p_raw text, p_lang text DEFAULT NULL
) RETURNS text AS $$
DECLARE
  v_key text := fn_alias_key(p_raw);
  v_entities uuid[];
  v_scoped uuid[];
BEGIN
  SELECT array_agg(DISTINCT e.entity_id) INTO v_entities
  FROM entity_aliases a JOIN entities e ON e.entity_id=a.entity_id
  WHERE a.organization_id=p_org AND a.alias_hash=v_key AND a.status='ACTIVE'
    AND (a.language IS NULL OR a.language=p_lang OR p_lang IS NULL);

  IF v_entities IS NULL OR cardinality(v_entities)=0 THEN RETURN 'UNRESOLVED'; END IF;
  IF cardinality(v_entities)=1 THEN RETURN 'RESOLVED'; END IF;

  SELECT array_agg(DISTINCT e.entity_id) INTO v_scoped
  FROM entities e WHERE e.entity_id = ANY(v_entities) AND e.workspace_id = p_ws;
  IF v_scoped IS NOT NULL AND cardinality(v_scoped)=1 THEN RETURN 'RESOLVED'; END IF;

  INSERT INTO entity_resolution_candidates(organization_id, raw_alias, alias_hash, workspace_id,
      candidate_entity_id, status, created_at)
  SELECT p_org, p_raw, v_key, p_ws, e.entity_id, 'OPEN', now()
  FROM entities e WHERE e.entity_id = ANY(v_entities);
  RETURN 'AMBIGUOUS';
END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path=public;

CREATE OR REPLACE FUNCTION approve_revision(
  p_knowledge uuid, p_revision uuid, p_expected uuid,
  p_review uuid, p_task uuid, p_target text
) RETURNS text AS $$
DECLARE
  v_item knowledge_items%ROWTYPE;
  v_rev knowledge_revisions%ROWTYPE;
BEGIN
  IF current_actor_type() <> 'USER' THEN
    RAISE EXCEPTION 'FORBIDDEN: non-USER actor cannot approve';
  END IF;

  SELECT * INTO v_item FROM knowledge_items WHERE knowledge_id=p_knowledge FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF NOT has_permission('approve', v_item.workspace_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: missing approve permission';
  END IF;
  IF v_item.current_revision_id IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'STALE_REVISION';
  END IF;

  SELECT * INTO v_rev FROM knowledge_revisions WHERE revision_id=p_revision;
  IF NOT FOUND OR v_rev.knowledge_id<>p_knowledge OR v_rev.status<>'PENDING_REVIEW' THEN
    RAISE EXCEPTION 'STALE_REVISION';
  END IF;
  IF NOT approval_applicable(p_review) THEN RAISE EXCEPTION 'CONFLICT: review not applicable'; END IF;

  IF v_rev.created_by_id = current_actor_id() AND NOT self_approval_allowed(v_item.organization_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: self approval';
  END IF;

  IF v_item.current_revision_id IS NOT NULL THEN
    UPDATE knowledge_revisions SET status='SUPERSEDED', superseded_at=now()
     WHERE revision_id=v_item.current_revision_id;
  END IF;
  UPDATE knowledge_revisions SET status='APPROVED' WHERE revision_id=p_revision;
  PERFORM set_config('app.approval_helper','on',true);
  UPDATE knowledge_items SET current_revision_id=p_revision, status='APPROVED',
         authority=v_rev.authority, updated_at=now() WHERE knowledge_id=p_knowledge;
  PERFORM set_config('app.approval_helper','off',true);
  UPDATE review_tasks SET status='DECIDED', review_id=p_review
   WHERE review_task_id=p_task AND target_type::text=p_target AND target_id=p_knowledge
     AND revision_id=p_revision AND content_hash=v_rev.content_hash;
  INSERT INTO audit_events(organization_id, actor_type, actor_id, action, target_type,
      target_id, after_hash, request_id)
  VALUES (v_item.organization_id, current_actor_type(), current_actor_id(),
      'revision.approved','KNOWLEDGE_REVISION',p_revision,v_rev.content_hash,gen_random_uuid());
  RETURN 'APPROVED';
END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path=public;
