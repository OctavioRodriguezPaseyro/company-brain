import { describe, expect, it } from 'vitest';
import {
  MEMBER_TOKEN, ORG_ID, OWNER_TOKEN, PROJECT_WS, REVIEWER_TOKEN,
  admin, api, asRuntime, contextFor, createProposal, findTaskFor,
} from './helpers.js';

async function verifyChain(): Promise<number> {
  const events = await admin.query(
    `SELECT seq, prev_hash, event_hash FROM audit_events WHERE organization_id=$1 ORDER BY seq`,
    [ORG_ID],
  );
  let previous = '0'.repeat(64);
  for (const event of events.rows) {
    expect(event.prev_hash, `event ${event.seq} prev_hash`).toBe(previous);
    expect(event.event_hash, `event ${event.seq} event_hash`).toMatch(/^[0-9a-f]{64}$/);
    previous = event.event_hash;
  }
  return events.rows.length;
}

describe('AC-11 audit events are append-only and hash-chained', () => {
  it('keeps one unbroken chain across different actors', async () => {
    // A contributor's events must chain against the reviewer/owner events.
    const proposal = await createProposal(MEMBER_TOKEN, { workspaceId: PROJECT_WS, type: 'NOTE' });
    expect(proposal.status).toBe(202);
    const task = await findTaskFor(proposal.body.knowledgeId);
    const approval = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(approval.status).toBe(200);
    const count = await verifyChain();
    expect(count).toBeGreaterThan(2);
  });

  it('shows the whole history to audit roles and only its own events to other actors', async () => {
    const owner = await api('GET', '/v1/audit', OWNER_TOKEN);
    expect(owner.status).toBe(200);
    expect(owner.body.events.length).toBeGreaterThan(0);

    const memberId = (await contextFor(MEMBER_TOKEN)).actorId;
    const member = await api('GET', '/v1/audit', MEMBER_TOKEN);
    expect(member.status).toBe(200);
    for (const event of member.body.events) expect(event.actor_id).toBe(memberId);
    // It never sees other actors' events.
    expect(member.body.events.some((e: any) => e.actor_id !== memberId)).toBe(false);
  });

  it('does not update or delete audit events even for an audit-permitted actor', async () => {
    const owner = await contextFor(OWNER_TOKEN);
    await expect(asRuntime(owner, async (client) => {
      await client.query(`UPDATE audit_events SET action='tampered' WHERE organization_id=$1`, [owner.organizationId]);
    })).rejects.toThrow(/update not allowed/);
    const before = await admin.query('SELECT count(*)::int AS n FROM audit_events WHERE organization_id=$1', [owner.organizationId]);
    await asRuntime(owner, async (client) => {
      // The restrictive DELETE policy filters the rows before the trigger.
      const deleted = await client.query(`DELETE FROM audit_events WHERE organization_id=$1`, [owner.organizationId]);
      expect(deleted.rowCount).toBe(0);
    });
    const after = await admin.query('SELECT count(*)::int AS n FROM audit_events WHERE organization_id=$1', [owner.organizationId]);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('rejects audit rows attributed to another actor', async () => {
    const owner = await contextFor(OWNER_TOKEN);
    const reviewer = await contextFor(REVIEWER_TOKEN);
    await expect(asRuntime(owner, async (client) => {
      await client.query(
        `INSERT INTO audit_events(organization_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1,'USER',$2,'forged.event','KNOWLEDGE',gen_random_uuid())`,
        [owner.organizationId, reviewer.actorId],
      );
    })).rejects.toThrow(/row-level security/);
  });
});
