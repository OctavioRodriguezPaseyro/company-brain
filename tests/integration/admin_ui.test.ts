import { describe, expect, it } from 'vitest';
import { MEMBER_TOKEN, OWNER_TOKEN, api, uiLogin } from './helpers.js';

describe('admin screens (Phase 10)', () => {
  it('shows the audit history with a verified hash chain', async () => {
    const session = await uiLogin(OWNER_TOKEN);
    const res = await api('GET', '/ui/audit', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('Audit history');
    expect(res.body).toContain('chain verified');
    expect(res.body).toContain('Event hash');
    expect(res.body).not.toContain('chain broken');
  });

  it('shows job health to administrators', async () => {
    const session = await uiLogin(OWNER_TOKEN);
    const res = await api('GET', '/ui/maintenance', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('Maintenance &amp; health'.replace('&amp;', '&'));
    expect(res.body).toContain('Jobs');
    expect(res.body).toMatch(/no expired leases|expired lease/);
  });

  it('hides job details from non-administrators', async () => {
    const session = await uiLogin(MEMBER_TOKEN);
    const res = await api('GET', '/ui/maintenance', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('require an administrator');
  });
});
