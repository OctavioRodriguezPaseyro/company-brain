# Erasure assessment: crypto-shredding and audit retention (OQ-007)

- **Status:** self-assessment, engineering-level. **Not legal advice.**
- **Date:** 2026-12-23
- **Scope:** `05 §7–§8`, `03 §8–§9, §12`, `04 §6`, `11 §6`, `15 OQ-007/OQ-011`, `docs/governance/roadmap/phase-04-05-plan.md` Phase 5.
- **Requested decision:** close `OQ-007` as *engineering design accepted; deployer responsible; no formal legal review available* (see §9).

**Evidence labels used throughout**

| Tag | Meaning |
|---|---|
| **[F]** | Established fact: stated in a primary text or an official document cited here. |
| **[P]** | Reasoned position: an argument drawn from sources, not settled law. |
| **[U]** | Unverified assumption: plausible but not confirmed; must not be relied on without checking. |

## 1. Disclaimer and roles

This document is written by the Company Brain project, not by a lawyer. It is a structured self-assessment, not legal advice, and it creates no lawyer–client relationship. A company that self-hosts Company Brain is the **data controller** of the personal data it puts into the system: it determines the purposes and means of processing ([GDPR Art 4(7)](https://gdpr-info.eu/art-4-gdpr/)). The project and its maintainers are **not** controllers or processors of data in a self-hosted deployment; they receive no data unless a deployment sends it to them (support, telemetry if ever added). If a hosting provider operates an instance on another company's behalf, that provider may be a processor and needs an Art 28 DPA with the controller. Other self-hosted projects document the same split ([Nextcloud](https://nextcloud.com/compliance), [Vulos](https://vulos.org/legal/dpa), [Nebutra](https://github.com/Nebutra/Nebutra-Sailor/blob/main/docs/legal/dpa-template.md)). Nothing in this document can substitute for advice from a qualified lawyer in the deployment's jurisdiction.

## 2. What the design does

**Key hierarchy [F, from the design documents]**

1. A KMS holds a **per-user key-encryption key (KEK)** referenced by `users.key_id`, and an **organization KEK** for company-owned knowledge (`05 §8.2`, Phase 5 plan).
2. Each personal record gets a **data encryption key (DEK)**; the DEK is wrapped by the user KEK and stored as `wrapped_dek` next to `content_ciphertext`, `structured_ciphertext` (`knowledge_revisions`) or `quote_ciphertext` (`knowledge_evidence`), with `key_id` identifying the KEK (`03 §8`).
3. The `CH-CANON-v1` content hash is computed over the **plaintext** at write time and stored, so integrity can be checked after decryption or after erasure ([`03 §8`](../design/03-POSTGRESQL-SCHEMA.md); `05 §8.2`).

**Erasure flow [F]** (`05 §8.2`, `03 §9 erasure_requests`): an `erasure_requests` row (status `REQUESTED → IN_REVIEW → APPROVED → EXECUTED`, with `legal_hold`, `reviewed_by`, `key_destroyed_at`, `executed_at`) is reviewed by a holder of the `erase` permission; on execution the user KEK is destroyed, `users.status = 'ERASED'`, `users.email`/`display_name` are overwritten with tombstones, credentials and memberships are revoked, and review references become tombstone IDs. Company-owned approved knowledge stays under the organization key and is **not** deleted. Backups are handled by destroying the backup copies of the key so a restore cannot resurrect erased content (`05 §8.2` item 5, `11 §6.1`, test `T-069`).

**What physically remains after erasure [F]:** the immutable rows, the ciphertext, the wrapped DEK, the `key_id` UUID, timestamps, foreign keys (`created_by_id`, `reviewer_id`, `owner_user_id`), the hash chain, hashes computed over plaintext, and a tombstoned `users` row. The design's intent is that this residue is no longer readable as personal content.

| Residual artifact | After erasure | Assessment |
|---|---|---|
| Ciphertext + `wrapped_dek` | Remains | No longer decryptable **if** every KEK copy is gone; still personal data while decryptable |
| `key_id`, timestamps, target IDs | Remain | Pseudonymous metadata; linkable by the controller |
| `users` row | Email/name tombstoned | Stable `user_id` UUID remains |
| Audit `actor_id`, `on_behalf_of_id` | Remain | Linkable pseudonym across all events |
| Hashes over plaintext | Remain | Guess-confirmation risk for low-entropy values |
| Company knowledge under org key | Readable | Outside the scope of user erasure |
| `source_revisions.raw_bytes` | Readable | Not in the erasure map today |
| Backups | Ciphertext | Safe only if backup key copies are destroyed |

**Legal hold [P]:** a hold must stop key destruction, and only a legal function should clear it. Art 18 (restriction) is the better frame than erasure while a hold is active. The design has `legal_hold` and `ON_HOLD`; the authority to set and clear it is a policy question the deployer must answer, not something the software can decide.

**Scope limit [P]:** the per-user KEK covers content attributable to a *user* of the deployment. A data subject who is merely mentioned in company knowledge (a customer, a candidate, a third party in an email) is covered by the organization key, which is not destroyed. The mechanism is therefore an erasure tool for departing or requesting users, not a general Art 17 mechanism for every data subject.

## 3. The case that crypto-shredding can count as erasure

- **Identifiability is the legal test.** Personal data is information relating to an identified or identifiable person ([Art 4(1)](https://gdpr-info.eu/art-4-gdpr/)). Recital 26 says identifiability is judged by "all the means reasonably likely to be used", considering cost, time, available technology and technological developments ([Recital 26](https://gdpr-info.eu/recitals/no-26/)). If every copy of the KEK is irreversibly destroyed, decrypting AES-class ciphertext is not a means reasonably likely to be used by the controller or anyone else. On that reading the ciphertext is no longer personal data, or is at least no longer attributable to the subject. **[P, supported by F]**
- **Art 17 does not prescribe a mechanism.** It requires erasure of personal data; Art 4(2) treats "erasure or destruction" as processing operations ([Art 17](https://gdpr-info.eu/art-17-gdpr/), [Art 4](https://gdpr-info.eu/art-4-gdpr/)). The Austrian data protection authority (DSB) held in 2018 that removing the personal reference ("anonymisation") can in principle be a means of erasure under Art 4(2) in conjunction with Art 17(1), provided neither the controller nor a third party can restore the link without disproportionate effort; complete irreversibility is not required ([DSB-D123.070/0005-DSB/2018, RIS summary](https://ogd.ris.bka.gv.at/Dokumente/Dsk/DSBT_20180913_DSB_D123_070_0005_DSB_2018_00/DSBT_20180913_DSB_D123_070_0005_DSB_2018_00.html); [Wolf Theiss](https://www.wolftheiss.com/insights/austrian-gdpr-tracker-data-protection-authority-on-erasure-by-way-of-anonymization)). This is an anonymisation case, not a key-destruction case, so it supports the principle rather than deciding crypto-shredding. **[F for the decision, P for the extension]**
- **Identifiability is relative.** The CJEU held in *EDPS v SRB* (C-413/23 P, 4 September 2025) that pseudonymised data are not personal data "in all cases and for every person": pseudonymisation may prevent persons other than the controller from identifying the subject, while remaining personal for a controller that holds additional information ([CURIA press release](https://curia.europa.eu/site/upload/docs/application/pdf/2025-09/cp250107en.pdf), [judgment summary](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML?uri=CELEX%3A62023CJ0413_RES)). After key destruction, the argument that no relevant party has the means to attribute the data is stronger. **[F for the holding, P for the application]**
- **Art 17 can be satisfied by technical and organisational measures.** In *Proximus* (C-129/21, 27 October 2022) the CJEU treated a subscriber's request to be removed from directories as exercising erasure and required the controller to take reasonable steps to inform search engines ([press release](https://curia.europa.eu/jcms/upload/docs/application/pdf/2022-10/cp220171en.pdf), [judgment](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML?uri=CELEX%3A62021CJ0129)). Deletion need not always be physical destruction. **[F, P for extension]**
- **Regulators have treated key destruction as moving toward erasure.** The CNIL's blockchain guidance says deleting a keyed-hash secret key or encryption key makes data "practically inaccessible" and "closer to the effects of data erasure", while noting it is not "strictly speaking" erasure and that equivalence must be evaluated ([CNIL, 2018](https://www.cnil.fr/en/blockchain-and-gdpr-solutions-responsible-use-blockchain-context-personal-data), [PDF](https://www.cnil.fr/sites/cnil/files/atoms/files/blockchain_en.pdf)). The CNIL also tells controllers to erase data in backups or provide an alternative that does not restore erased data ([CNIL sheet 13](https://www.cnil.fr/en/sheet-ndeg13-prepare-exercise-peoples-rights)). **[F]**
- **Technical standards recognise cryptographic erase.** NIST SP 800-88 Rev 1 defines cryptographic erase (CE) as sanitising the keys rather than the data, leaving only ciphertext; it states that with strong cryptography the effort to decrypt is the lesser of the key strength and the algorithm strength ([NIST SP 800-88r1, §2.6](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-88r1.pdf)). Rev 2 (September 2025) adds preconditions: no prior plaintext on the medium, ≥128-bit strength, all key copies sanitised, validated modules for federal use ([NIST SP 800-88r2](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-88r2.pdf)). NIST describes a sanitisation technique, not a legal conclusion. **[F]**
- **Encryption and key lifecycle are expected security measures.** Art 32 lists encryption and pseudonymisation, and requires regular testing of effectiveness ([Art 32](https://gdpr-info.eu/art-32-gdpr/)). The ICO says keys should have a finite lifespan and be securely deleted when no longer required ([ICO encryption guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/security/encryption/how-do-we-implement-encryption)). Destroying keys at end of life is normal key management, not an exotic theory. **[F]**

**Net position [P]:** crypto-shredding is a defensible way to satisfy Art 17 where (a) every copy of the key is gone, (b) the remaining metadata cannot attribute the data to the person by reasonably likely means, and (c) the controller documents and evidences both. It is not automatically erasure, and no court has held that it is.

**What would strengthen the case [P]:** a documented key inventory and destruction evidence (KMS audit trail, two-person approval, alarms); no plaintext copies in logs, caches or exports; keyed rather than plain-text-derived hashes; a short interval between disable and final destruction; a restore drill proving that erased content cannot return; and a retention matrix that minimises the residual metadata instead of keeping it for seven years by default.

## 4. Counter-arguments and limits

- **Ciphertext is still personal data while it can be decrypted.** The EDPB states that encrypted personal data remains personal data and that after deleting the decryption key the data is unintelligible "only for as long as the algorithm is not broken" (EDPB Guidelines 02/2025 on blockchain, as quoted by [VSO, secondary](https://veritaschain.org/blog/posts/2026-01-18-crypto-shredding-gdpr-mifid-ii-reconciliation/); [EDPB guidelines page](https://www.edpb.europa.eu/documents/guideline/guidelines-022025-on-processing-of-personal-data-through-blockchain_en)). The EDPB has not endorsed key destruction as erasure. **[F/P]**
- **Pseudonymised data stays personal data when additional information exists anywhere.** The EDPB's pseudonymisation guidelines say pseudonymised data remain personal data even where another party keeps the additional information, and that erasing the controller's additional information leads to anonymity only if the conditions for anonymity are met ([EDPB Guidelines 01/2025](https://www.edpb.europa.eu/documents/guideline/guidelines-012025-on-pseudonymisation_en), [PDF](https://www.edpb.europa.eu/system/files/2025-01/edpb_guidelines_202501_pseudonymisation_en.pdf)). **[F]**
- **Metadata and linkability survive.** `actor_id` is a stable user UUID in every audit event; `created_by_id`, `reviewer_id`, `owner_user_id` and `organization_members` rows point to the same tombstoned user. Tombstoning `email` and `display_name` does not anonymise a UUID. If the deploying company can link that UUID to a person through HR, payroll, authored company knowledge or context, the audit data remains personal data for that controller. **[P, from the schema]**
- **Hashes computed over plaintext enable confirmation.** `content_hash`, `quote_hash` and `alias_hash` are stored over plaintext (`03 §8`; `CH-CANON-v1`). For low-entropy values (an email alias, a short quote) an attacker with the ciphertext cannot decrypt, but can test guesses against the hash. Keyed hashes (HMAC) with a key destroyed at erasure would be stronger. **[P]**
- **Key copies are the weakest link.** NIST requires all copies of the target key and all keys below it in the hierarchy to be sanitised. Copies can exist in KMS replicas, imported key material, HSM backups, application caches, configuration management state, logs or memory. AWS notes that multi-Region replica keys must be deleted, and that a KMS key's waiting period begins only when the last replica is deleted ([AWS KMS: deleting keys](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html)). **[F]**
- **The KMS waiting period is not immediate destruction.** AWS requires 7–30 days (default 30) and the actual deletion can be up to 24 hours later ([ScheduleKeyDeletion](https://docs.aws.amazon.com/kms/latest/APIReference/API_ScheduleKeyDeletion.html), [deleting keys](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html)). GCP key versions are scheduled for destruction, restorable during the window, with a configurable duration (24 hours minimum, 120 days maximum; 30 days default for new keys) ([GCP: destroy and restore](https://docs.cloud.google.com/kms/docs/destroy-restore), [key states](https://docs.cloud.google.com/kms/docs/key-states), [FAQ](https://cloud.google.com/kms/docs/faq)). During the window IAM principals can still cancel or restore. **[F]**
- **Cached plaintext data keys outlive the KMS key.** AWS explains that the effect on data keys is delayed: a data key already in use keeps working until the KMS key is needed again ([AWS: unusable KMS keys](https://docs.aws.amazon.com/kms/latest/developerguide/unusable-kms-keys.html)). Any process, cache or backup holding a plaintext DEK defeats erasure until it is purged. **[F]**
- **Derived copies are outside the ciphertext columns.** Logs, traces, notification/outbox payloads (designed to be minimised but still JSON), idempotency responses, exported reports, search indexes and, from Phase 7, embeddings can contain or encode personal content. Key destruction covers none of them unless they are also erased or keyed. **[P]**
- **Raw source bytes are plaintext in the MVP.** `source_revisions.raw_bytes` stores the original document bytes inline (`03 §6`), and the erasure map in `05 §8.2` does not cover them. A personal document ingested as a source survives erasure. **[P, from the schema]**
- **Non-user data subjects are not covered.** As noted in §2, a customer mentioned in a note is protected by the organization key, which survives. **[P]**
- **Misclassification defeats the mechanism.** Personal content written into a company workspace under the organization key is not shredded. The design relies on a classification rule that the Phase 5 plan lists as a risk. **[P]**
- **You trust the KMS operator.** HSM behaviour, internal replication and backup are attested by the provider, not verifiable by the controller. In GCP's words, a destroyed key version makes data "permanently unrecoverable" ([GCP: delete KMS resources](https://docs.cloud.google.com/kms/docs/delete-kms-resources)); that is a provider statement. **[U for the internals]**
- **Cryptographic assumptions can age.** The EDPB's "as long as the algorithm is not broken" caveat is the long-term confidentiality question; AES-256 with a 7-year audit horizon is a different risk calculus from a 70-year one. **[P]**

**The strongest sceptical reading [P]:** even with the KEK destroyed, the controller still holds the user UUID, the review and membership records and the audit sequence, and can re-link them to a person through HR or other systems. On that view the data is not anonymous at all; it is pseudonymised data whose further processing must be justified by a legal basis, and key destruction is a security measure (Art 32) or a restriction (Art 18), not erasure (Art 17). A DPA could take this view. The answer is not to assert anonymity but to minimise the metadata, document the retention basis, and be honest that the legal effect is a matter of degree.

## 5. Jurisdiction notes (high level, no certainty claimed)

| Jurisdiction | Position relevant to this design | Status |
|---|---|---|
| **EU/EEA (GDPR)** | Art 17 erasure, Art 5(1)(e) storage limitation, recital 26 identifiability. No court has decided crypto-shredding as erasure; the EDPB is cautious; the Austrian DSB accepted anonymisation as erasure in principle; the CNIL sees key destruction as approaching erasure, not as strict erasure. National implementation and employment law add requirements. | Unsettled. **[F/P]** |
| **UK (UK GDPR/DPA 2018)** | Same erasure/identifiability structure. ICO encryption guidance treats encryption as a security measure and requires Art 17 to be considered for backup retention ([ICO encryption scenarios](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/security/encryption/encryption-scenarios)). The ICO's DLT guidance work discusses crypto-shredding as a PET but says PETs do not in themselves demonstrate compliance ([ICO consultation response summary, Dec 2026](https://ico.org.uk/about-the-ico/responses-to-ico-consultations/summary-of-responses-to-the-ico-consultation-on-draft-distributed-ledger-technologies-dlt-guidance)). The Data (Use and Access) Act 2025 is changing UK data law; re-check. | No direct ICO endorsement located. **[U]** |
| **US (California CCPA/CPRA)** | §1798.105 gives a deletion right with exceptions (including security incidents and legal obligations). "Deidentified" is a defined category requiring reasonable measures, a public commitment not to reidentify and contractual obligations of recipients ([Cal. Civ. Code §1798.140](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.140); [CCPA statute PDF](https://cppa.ca.gov/pdf/20260101_ccpa_statute.pdf)). Key destruction alone does not meet that definition; the public-commitment and contract elements are missing. Other states (Virginia, Colorado, Connecticut, Texas and others) have similar deletion rights with different exceptions. Sector regimes (HIPAA, SOX/SEC 17a-4, GLBA) may require retention. | Needs local counsel. **[P/U]** |

Other laws (Brazil LGPD, Canada PIPEDA, Australia Privacy Act, India DPDP Act, South Africa POPIA, Japan APPI) each define deletion, retention and anonymisation differently. They are **out of scope [U]**: a deployer in those jurisdictions must obtain its own advice before relying on this mechanism.

Two cross-cutting points. First, Member State commercial and tax law can require records to be kept for years (commonly cited examples are 6–10 years in Germany under the Commercial Code and Fiscal Code); those obligations are specific and a lawyer must map them to Company Brain data classes **[U: exact periods not verified here]**. Second, if the KMS or backups sit outside the EEA/UK, the Chapter V transfer rules apply to the key metadata even if the content is encrypted **[P]**.

## 6. Audit retention versus erasure

- **Storage limitation applies to audit metadata.** Art 5(1)(e) requires identifiable data to be kept no longer than necessary. An append-only chain is not exempt from that principle just because it is immutable. **[F]**
- **Art 17 has exceptions.** Art 17(3)(b) allows processing needed to comply with a legal obligation; Art 17(3)(e) allows processing needed for the establishment, exercise or defence of legal claims ([Art 17(3)](https://gdpr-info.eu/art-17-gdpr/)). A general 7-year retention target is not by itself a legal obligation or a legal claim. The exception applies "to the extent" the processing is necessary. **[F/P]**
- **Security logs are an Art 32 measure.** Audit events support integrity and accountability (Art 5(2), Art 32). Security logging can also rest on a legitimate interest or a legal obligation, but it still needs minimisation and a retention period. **[F/P]**
- **The EDPB found retention periods a recurring weakness.** Its 2025 coordinated enforcement on erasure (32 authorities, 764 controllers) reports unclear retention periods, weak anonymisation used in place of deletion, and problems with backups ([EDPB CEF report, Feb 2026](https://www.edpb.europa.eu/system/files/2026-02/edpb_cef-report_2025_right-to-erasure_en.pdf), [news item](https://www.edpb.europa.eu/news/edpb-identifies-challenges-hindering-the-full-implementation-of-the-right-to-erasure_en)). **[F]**
- **The hash chain can survive without the personal metadata.** Event type, target IDs, hashes and sequence are integrity data; `actor_id`, `on_behalf_of_id` and free-form metadata are the personal part. A retention design that separates them is easier to defend than one that keeps everything for seven years. **[P]**
- **The current design keeps everything.** `audit_events` is immutable (`03 §12`), the target is 7 years (`NFR-009`, `05 §7.3`), backups follow the same retention, and erasure does not rewrite audit history (`05 §7.3`, `§8`). `OQ-011` is still open. **[F]**
- **Recommendation [P]:** make retention a per-deployment configuration with a documented matrix (data class, purpose, legal basis, period, hold override); default security logs to a shorter period than legal records; support partition-based archival and expiry rather than row mutation; require a legal-hold procedure controlled by a legal function, not by the same administrator who requests erasure. Do not market 7 years as a default until a deployer's counsel has justified it.

### 6.1 Implications for OQ-011

`OQ-011` (backup and audit retention) is separate from `OQ-007` but blocks the same release. A defensible starting point **[P, subject to counsel]**:

| Data class | Suggested default | Basis |
|---|---|---|
| Security/access logs and audit metadata containing identifiers | 6–12 months, configurable | Art 32, minimisation; shorter is easier to justify |
| Legal/provenance records needed to defend claims | Per hold or statutory duty, not a blanket 7 years | Art 17(3)(b)/(e) |
| Database backups | 30 days daily / 12 weeks weekly / 12 months monthly as designed | Restore needs; key destruction makes old backups unreadable |
| Erasure request records | Retain as evidence of compliance, with minimal content | Accountability, Art 5(2) |

The numbers in the design are a proposal, not a verified legal requirement. A deployer must confirm them.

## 7. Recommended posture for an OSS project with no lawyer

### 7.1 Engineering requirements (software must)

| ID | Requirement | Why |
|---|---|---|
| E-01 | Encrypt personal content at write with per-record DEK wrapped by the user KEK; never persist plaintext DEKs; purge plaintext DEK caches and restart consumers after erasure. | §3, §4 (cached data keys). |
| E-02 | Destroy **all** key versions, replicas and imported material; reconcile a key inventory; separate KMS account/project; IAM deny plus two-person control and alarms. | §4; AWS/GCP docs. |
| E-03 | Disable the KEK immediately, schedule the shortest allowed destruction window, and report `EXECUTED` only when destruction is final (or map the waiting period explicitly in `erasure_requests` status). | Art 17 "without undue delay"; KMS waiting periods. |
| E-04 | Prove with a restore drill (`T-069`) that a pre-erasure backup cannot decrypt erased content; if a restore is ever used, re-apply tombstones before exposure. | `11 §6.2`; ICO/CNIL backup guidance. |
| E-05 | Cover the full erasure map, including `source_revisions.raw_bytes`/extracted text, `idempotency_keys.response_json`, `verification_runs.details`, notification/outbox/job payloads, logs, traces and exports. | §4; schema review. |
| E-06 | Replace plaintext-derived hashes of personal values with keyed hashes (HMAC) whose key is destroyed at erasure, or otherwise prevent confirmation attacks. | §4 (hash confirmation). |
| E-07 | Keep audit metadata to an allowlist of non-personal fields; the current trigger blocks named keys only (`03 §12`), so enforcement must be tested, not assumed. | `05 §7.2`; schema. |
| E-08 | Provide a record-level path for data subjects who are not users (redaction of mutable copies, per-record key, or a documented refusal basis). | §2 scope limit. |
| E-09 | Add a classification guard: personal-workspace content must use the user key, and the executor must assert the subject key is not the organization key. | Phase 5 plan. |
| E-10 | Cover Phase 7 embeddings and any projection: exclude personal content or make derived vectors erasable. | §4. |
| E-11 | Record recipients/processors and notify them on erasure (Art 19), including backup and hosting providers. | Art 19. |
| E-12 | Test the negative: after destruction, decryption fails, the audit chain verifies, company knowledge remains readable, and no plaintext exists in any covered store. | `05 §11`. |

### 7.2 Deployer documentation must say

- You are the controller; the maintainers are not your processor in a self-hosted deployment. If a host operates the instance, you need a DPA with that host.
- Crypto-shredding is a **measure**, not a guarantee that Art 17 is satisfied in your jurisdiction. Document your own legal position and retention matrix.
- The KMS must be in a separate account/project with least privilege, two-person destruction, alarms and a key inventory; rotation is not erasure.
- Backups must not contain usable KEKs; run restore drills; never restore erased data into production without re-applying tombstones.
- Audit and backup retention must be set and justified per data class; legal hold overrides erasure only with a recorded basis.
- A DPIA is likely required; if employee data is processed, works-council/employment-law consultation may be required in some countries (e.g., Germany) **[U: local counsel]**.
- Third-party data subjects (customers, candidates) are not covered by per-user key destruction; plan another process.
- Model-provider processing, cross-border transfers and KMS/backup regions are separate compliance questions (Chapter V) not solved here.

### 7.3 Residual risk accepted by the project

- A supervisory authority or court may not accept key destruction as erasure in a given case **[P]**.
- Audit metadata and pseudonymous UUIDs may remain personal data for the controller **[P]**.
- Trust in the KMS/HSM operator and in the cryptographic assumptions remains **[U]**.
- Misclassification, legacy plaintext, operator error and incomplete key inventories remain risks until the Phase 5 tests pass.
- The project provides no legal warranty and no indemnity.

### 7.4 What would require a real lawyer

An actual contested erasure request; a DPA complaint or audit; deciding the Art 17 position for a specific EU state, the UK or a US state; employment/works-council questions; legal hold in litigation; sector rules (health, finance); DPIA sign-off; cross-border transfers; and any DPA, terms or liability document. The P5-1 gate in the Phase 5 plan stays open until a deployer's counsel signs a position; this document only supplies the technical record.

## 8. Sources

**Primary law and regulators**

- GDPR full text (official): https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng ; articles as fetched: Art 4 https://gdpr-info.eu/art-4-gdpr/ ; Art 5 https://gdpr-info.eu/art-5-gdpr/ ; Art 17 https://gdpr-info.eu/art-17-gdpr/ ; Art 32 https://gdpr-info.eu/art-32-gdpr/ ; Recital 26 https://gdpr-info.eu/recitals/no-26/
- CJEU C-129/21 *Proximus* (27 Oct 2022): https://eur-lex.europa.eu/legal-content/EN/TXT/HTML?uri=CELEX%3A62021CJ0129 ; press release https://curia.europa.eu/jcms/upload/docs/application/pdf/2022-10/cp220171en.pdf
- CJEU C-413/23 P *EDPS v SRB* (4 Sep 2025): press release https://curia.europa.eu/site/upload/docs/application/pdf/2025-09/cp250107en.pdf ; summary https://eur-lex.europa.eu/legal-content/EN/TXT/HTML?uri=CELEX%3A62023CJ0413_RES
- EDPB Guidelines 01/2025 on Pseudonymisation (consultation version, Jan 2025; final version not located as of Dec 2026 **[U]**): https://www.edpb.europa.eu/documents/guideline/guidelines-012025-on-pseudonymisation_en
- EDPB Guidelines 02/2025 on blockchain technologies (v2, Jul 2026): https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_202502_blockchain_v2_en.pdf ; page https://www.edpb.europa.eu/documents/guideline/guidelines-022025-on-processing-of-personal-data-through-blockchain_en
- EDPB CEF 2025 erasure report (10 Feb 2026): https://www.edpb.europa.eu/system/files/2026-02/edpb_cef-report_2025_right-to-erasure_en.pdf
- EDPB discussion paper on *EDPS v SRB* (Dec 2025): https://www.edpb.europa.eu/system/files/2025-12/stakeholder-event-20251212-discussion-paper_en.pdf
- ICO encryption guidance: https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/security/encryption/ ; scenarios https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/security/encryption/encryption-scenarios ; right to erasure https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-erasure/ ; DLT consultation summary https://ico.org.uk/about-the-ico/responses-to-ico-consultations/summary-of-responses-to-the-ico-consultation-on-draft-distributed-ledger-technologies-dlt-guidance
- CNIL blockchain guidance (2018): https://www.cnil.fr/en/blockchain-and-gdpr-solutions-responsible-use-blockchain-context-personal-data ; sheet 13: https://www.cnil.fr/en/sheet-ndeg13-prepare-exercise-peoples-rights ; cloud encryption (2026): https://cnil.fr/fr/les-pratiques-de-chiffrement-dans-linformatique-en-nuage-cloud-public
- Austrian DSB DSB-D123.070/0005-DSB/2018 (13 Sep 2018): https://ogd.ris.bka.gv.at/Dokumente/Dsk/DSBT_20180913_DSB_D123_070_0005_DSB_2018_00/DSBT_20180913_DSB_D123_070_0005_DSB_2018_00.html ; related decision commentary https://www.wolftheiss.com/insights/austrian-gdpr-tracker-data-protection-authority-on-erasure-by-way-of-anonymization ; German summary https://www.heise.de/news/Datenschutz-in-Oesterreich-Loeschen-heisst-nicht-unbedingt-vernichten-4303367.html
- Belgian DPA, Recommendation 03/2020 on data sanitisation: https://www.autoriteprotectiondonnees.be/publications/recommendation-n-03-2020-of-11-december-2020.pdf
- California CCPA: statute https://cppa.ca.gov/pdf/20260101_ccpa_statute.pdf ; §1798.140 https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.140 ; Attorney General https://oag.ca.gov/privacy/ccpa
- UK Ministry of Justice security guidance, data destruction (accepts key revocation/destruction): https://security-guidance.service.justice.gov.uk/data-destruction

**Technical standards and KMS**

- NIST SP 800-88 Rev 1 (2014): https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-88r1.pdf ; Rev 2 (2025): https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-88r2.pdf ; CSRC page https://csrc.nist.gov/pubs/sp/800/88/r2/final
- AWS KMS deleting keys: https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html ; ScheduleKeyDeletion: https://docs.aws.amazon.com/kms/latest/APIReference/API_ScheduleKeyDeletion.html ; unusable keys and data keys: https://docs.aws.amazon.com/kms/latest/developerguide/unusable-kms-keys.html
- Google Cloud KMS destroy/restore: https://docs.cloud.google.com/kms/docs/destroy-restore ; key states: https://docs.cloud.google.com/kms/docs/key-states ; FAQ: https://cloud.google.com/kms/docs/faq ; delete resources: https://docs.cloud.google.com/kms/docs/delete-kms-resources

**Open-source practice and secondary analyses**

- Nextcloud compliance (self-hosted: no processor relationship): https://nextcloud.com/compliance
- Vulos DPA page: https://vulos.org/legal/dpa
- Nebutra DPA template: https://github.com/Nebutra/Nebutra-Sailor/blob/main/docs/legal/dpa-template.md
- EIF DPA template: https://github.com/leocelis/eif/blob/main/DATA_PROCESSING_AGREEMENT.md
- OpenMed DPA template: https://openmed.life/docs/compliance/dpa-template/
- Aegis DPA template: https://github.com/OneStepAt4time/aegis/blob/main/docs/DPA_TEMPLATE.md
- SoK: Cryptographic Erasure on Public Ledgers (ePrint 2026/1109): https://eprint.iacr.org/2026/1109
- VSO, crypto-shredding and MiFID II reconciliation (secondary, Jan 2026): https://veritaschain.org/blog/posts/2026-01-18-crypto-shredding-gdpr-mifid-ii-reconciliation/
- Dhole Moments, Key Transparency and the right to be forgotten (secondary, 2024): https://soatok.blog/2024/11/21/key-transparency-and-the-right-to-be-forgotten

## 9. Decision record: OQ-007

- **Decision:** *Engineering design accepted; deployer responsible; no formal legal review available.*
- **Status:** closes `OQ-007` at the design level only. It does **not** close the production gate for a deployer processing real personal data; that gate is P5-1 in the Phase 5 plan and belongs to the deployer.
- **Basis:** the design's erasure is a defensible, documented position (§3), not a settled legal guarantee (§4–§5). The project has no lawyer and no budget; pretending to a legal conclusion would be worse than recording the position and its limits.
- **Conditions:**
  1. E-01…E-12 (§7.1) are implemented and tested before Phase 5 release; `T-069` restore drill passes.
  2. Deployer documentation (§7.2) ships with the software and states the controller role, KMS duties, backup duties and retention matrix.
  3. The project never describes crypto-shredding as "legally equivalent to erasure"; it says "designed to make personal content unrecoverable; deployers must assess legal sufficiency".
  4. `OQ-011` retention numbers are confirmed separately; the audit default is not hardcoded to 7 years without a per-deployment basis.
  5. Any deployment in a regulated context obtains its own legal review; the residual risks in §7.3 are accepted by the deployer, not by the project.
- **Revisit trigger:** any DPA decision or court ruling directly on key destruction as erasure; a deployer's legal review; a change to the key hierarchy (per-record keys, HSM, imported material) or to audit retention.

*End of assessment.*
