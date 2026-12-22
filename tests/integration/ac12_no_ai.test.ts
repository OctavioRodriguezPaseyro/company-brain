import { describe, expect, it } from 'vitest';
import { OWNER_TOKEN, api, createApprovedItem, unique } from './helpers.js';

const AI_PROVIDER_VARS = [
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_API_KEY',
  'AZURE_OPENAI_API_KEY', 'AWS_BEDROCK_MODEL_ID', 'AI_GATEWAY_URL',
];

describe('AC-12 knowledge retrieval works with no AI provider configured', () => {
  it('has no AI provider configuration in the environment', () => {
    for (const name of AI_PROVIDER_VARS) {
      expect(process.env[name], name).toBeUndefined();
    }
  });

  it('still serves health, retrieval and search', async () => {
    expect((await api('GET', '/health')).status).toBe(200);
    const term = unique('NoAi');
    const item = await createApprovedItem(OWNER_TOKEN, { title: term, content: `${term} content` });
    const detail = await api('GET', `/v1/knowledge/${item.knowledgeId}`, OWNER_TOKEN);
    expect(detail.status).toBe(200);
    expect(detail.body.revision.title).toBe(term);
    const search = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}`, OWNER_TOKEN);
    expect(search.status).toBe(200);
    expect(search.body.results.map((r: any) => r.knowledge_id)).toContain(item.knowledgeId);
  });
});
