import React, { useEffect, useState } from 'react';
import { useFetchClient } from '@strapi/strapi/admin';
const h = React.createElement;
function Page() {
  const { get, post } = useFetchClient();
  const [rows, setRows] = useState([]);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const load = () => get(`/reliable-webhooks/deliveries?page=${page}`).then(({ data }) => setRows(data.deliveries)).catch((e) => setError(e.response?.data?.error?.message || e.message));
  useEffect(() => { load(); }, [page]);
  async function detail(id) { try { const { data } = await get(`/reliable-webhooks/deliveries/${id}`); setSelected(data); } catch (e) { setError(e.message); } }
  async function retry(id) { try { await post(`/reliable-webhooks/deliveries/${id}/retry`); await load(); await detail(id); } catch (e) { setError(e.response?.data?.error?.message || e.message); } }
  return h('main', { style: { padding: 24, maxWidth: 1100 } },
    h('h1', null, 'Niezawodne webhooki'),
    error && h('p', { role: 'alert' }, error),
    h('button', { type: 'button', onClick: load }, 'Odśwież'),
    h('table', { style: { width: '100%', marginTop: 16 } },
      h('thead', null, h('tr', null, ['ID', 'Zdarzenie', 'Cel', 'Status', 'Próby', 'Następna próba', 'Odpowiedź'].map((x) => h('th', { key: x, style: { textAlign: 'left' } }, x)))),
      h('tbody', null, rows.map((row) => h('tr', { key: row.id },
        h('td', null, h('button', { type: 'button', onClick: () => detail(row.id) }, row.id)),
        h('td', null, row.eventType), h('td', null, row.destination), h('td', null, row.status),
        h('td', null, row.attempts), h('td', null, row.nextAttemptAt || '—'), h('td', null, row.lastStatusCode || row.lastError || '—'))))),
    h('p', null, h('button', { type: 'button', disabled: page <= 1, onClick: () => setPage(page - 1) }, 'Poprzednia'), ' ', page, ' ', h('button', { type: 'button', disabled: rows.length < 25, onClick: () => setPage(page + 1) }, 'Następna')),
    selected && h('section', null, h('h2', null, `Wysyłka ${selected.delivery.id}`),
      h('p', null, `Zdarzenie: ${selected.delivery.eventId}; status: ${selected.delivery.status}`),
      selected.delivery.status === 'failed' && h('button', { type: 'button', onClick: () => retry(selected.delivery.id) }, 'Ponów wysyłkę'),
      h('h3', null, 'Historia prób'),
      h('ul', null, selected.attempts.map((a) => h('li', { key: a.id }, `${a.startedAt}: ${a.statusCode || a.error || 'brak odpowiedzi'}; ${a.responseBody || ''}`)))));
}
export default { register(app) { app.addMenuLink({ to: 'plugins/reliable-webhooks', icon: () => h('span', null, '↗'), intlLabel: { id: 'reliable-webhooks.name', defaultMessage: 'Niezawodne webhooki' }, Component: async () => ({ default: Page }), permissions: [{ action: 'plugin::reliable-webhooks.read', subject: null }] }); app.registerPlugin({ id: 'reliable-webhooks', name: 'Niezawodne webhooki' }); } };
