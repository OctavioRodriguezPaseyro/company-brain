/**
 * Synthetic golden set: each case pairs a query (en/es) with the one document
 * a human would consider authoritative. Titles are fixed so re-runs reuse the
 * same corpus rows instead of duplicating them.
 *
 * This is a placeholder until real users label queries (OQ-015 decision):
 * it can compare retrieval stages, not prove product quality.
 */
export interface GoldenCase {
  id: string;
  language: 'en' | 'es';
  query: string;
  title: string;
  content: string;
}

export const GOLDEN_SET: GoldenCase[] = [
  {
    id: 'refund-window', language: 'en', title: 'Refund window policy',
    query: 'how long do we have to refund a customer',
    content: 'Refunds are accepted within 45 days of purchase for unused services.',
  },
  {
    id: 'medical-transport', language: 'en', title: 'Medical transport refund exception',
    query: 'medical transport refund limit',
    content: 'Medical transport refunds are automatic up to 90 days.',
  },
  {
    id: 'salary-bands', language: 'en', title: 'Salary confidentiality',
    query: 'who can see salary information',
    content: 'Salary bands are restricted to the HR workspace and its members.',
  },
  {
    id: 'vacaciones', language: 'es', title: 'Días de vacaciones',
    query: 'cuántos días de vacaciones me corresponden',
    content: 'Cada empleado recibe 25 días de vacaciones pagas por año calendario.',
  },
  {
    id: 'gastos', language: 'es', title: 'Rendición de gastos',
    query: 'qué necesito para rendir gastos',
    content: 'Toda rendición de gastos requiere comprobantes o recibos adjuntos.',
  },
  {
    id: 'viaje-medico', language: 'es', title: 'Excepción traslado médico',
    query: 'límite de reintegro de traslado médico',
    content: 'Los traslados médicos se reintegran automáticamente hasta 90 días.',
  },
];
