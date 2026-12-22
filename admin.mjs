import React, { useEffect, useState } from 'react';
import { useFetchClient } from '@strapi/strapi/admin';
import './admin.css';

const h = React.createElement;
const statusLabel = { queued: 'W kolejce', processing: 'Wysyłanie', delivered: 'Dostarczono', failed: 'Nieudane' };
const formatDate = (value) => value ? new Date(value).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const errorText = (error) => error.response?.data?.error?.message || error.message || 'Nie udało się wykonać operacji.';

function Page() {
  const { get, post } = useFetchClient();
  const [rows, setRows] = useState([]), [selected, setSelected] = useState(null);
  const [error, setError] = useState(''), [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false), [retrying, setRetrying] = useState(false);

  async function load() {
    setLoading(true); setError('');
    try { const { data } = await get(`/reliable-webhooks/deliveries?page=${page}`); setRows(data.deliveries); }
    catch (cause) { setError(errorText(cause)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [page]);
  async function detail(id) {
    setError('');
    try { const { data } = await get(`/reliable-webhooks/deliveries/${id}`); setSelected(data); }
    catch (cause) { setError(errorText(cause)); }
  }
  async function retry(id) {
    setRetrying(true); setError('');
    try { await post(`/reliable-webhooks/deliveries/${id}/retry`); await load(); await detail(id); }
    catch (cause) { setError(errorText(cause)); }
    finally { setRetrying(false); }
  }

  return h('main', { className: 'rw-page' },
    h('header', { className: 'rw-header' },
      h('div', null, h('p', { className: 'rw-eyebrow' }, 'MONITOR DOSTARCZEŃ'), h('h1', null, 'Niezawodne webhooki'), h('p', { className: 'rw-subtitle' }, 'Śledź dostarczenia, odpowiedzi i ponowne próby.')),
      h('button', { type: 'button', className: 'rw-button rw-button-secondary', onClick: load, disabled: loading }, loading ? 'Odświeżanie…' : 'Odśwież')),
    error && h('div', { className: 'rw-error', role: 'alert' }, error),
    h('section', { className: 'rw-card', 'aria-label': 'Lista wysyłek' },
      h('div', { className: 'rw-card-heading' }, h('div', null, h('h2', null, 'Wysyłki'), h('p', null, `Strona ${page} · ${rows.length} pozycji`))),
      rows.length ? h('div', { className: 'rw-table-scroll' },
        h('table', { className: 'rw-table' },
          h('thead', null, h('tr', null, ['Zdarzenie', 'Cel', 'Status', 'Próby', 'Następna próba', ''].map((title, index) => h('th', { key: index, scope: 'col' }, title)))),
          h('tbody', null, rows.map((row) => h('tr', { key: row.id },
            h('td', null, h('strong', { className: 'rw-event' }, row.eventType), h('span', { className: 'rw-muted rw-ellipsis', title: row.eventId }, row.eventId)),
            h('td', null, h('span', { className: 'rw-destination' }, row.destination)),
            h('td', null, h('span', { className: `rw-status rw-status-${row.status}` }, statusLabel[row.status] || row.status)),
            h('td', null, h('span', { className: 'rw-count' }, row.attempts)),
            h('td', { className: 'rw-date' }, formatDate(row.nextAttemptAt)),
            h('td', null, h('button', { type: 'button', className: 'rw-link', onClick: () => detail(row.id), 'aria-label': `Zobacz szczegóły wysyłki ${row.id}` }, 'Szczegóły →')))))))
        : h('div', { className: 'rw-empty' }, h('strong', null, loading ? 'Wczytywanie…' : 'Brak wysyłek'), h('p', null, loading ? 'Pobieram dane.' : 'Nowe zdarzenia pojawią się tutaj po dodaniu do kolejki.')),
      h('nav', { className: 'rw-pagination', 'aria-label': 'Strony wysyłek' },
        h('button', { type: 'button', className: 'rw-button rw-button-secondary', disabled: loading || page <= 1, onClick: () => setPage(page - 1) }, '← Poprzednia'),
        h('span', null, `Strona ${page}`),
        h('button', { type: 'button', className: 'rw-button rw-button-secondary', disabled: loading || rows.length < 25, onClick: () => setPage(page + 1) }, 'Następna →'))),
    selected && h('section', { className: 'rw-card rw-detail', 'aria-label': `Szczegóły wysyłki ${selected.delivery.id}` },
      h('div', { className: 'rw-card-heading rw-detail-heading' },
        h('div', null, h('p', { className: 'rw-eyebrow' }, `WYSYŁKA #${selected.delivery.id}`), h('h2', null, selected.delivery.eventType), h('p', { className: 'rw-muted rw-ellipsis', title: selected.delivery.eventId }, selected.delivery.eventId)),
        h('button', { type: 'button', className: 'rw-button rw-button-secondary', onClick: () => setSelected(null), 'aria-label': 'Zamknij szczegóły' }, 'Zamknij')),
      h('div', { className: 'rw-facts' },
        h('div', null, h('span', null, 'Cel'), h('strong', null, selected.delivery.destination)),
        h('div', null, h('span', null, 'Status'), h('strong', null, statusLabel[selected.delivery.status] || selected.delivery.status)),
        h('div', null, h('span', null, 'Próby'), h('strong', null, selected.delivery.attempts)),
        h('div', null, h('span', null, 'Dostarczono'), h('strong', null, formatDate(selected.delivery.deliveredAt)))),
      selected.delivery.status === 'failed' && h('button', { type: 'button', className: 'rw-button rw-button-primary', disabled: retrying, onClick: () => retry(selected.delivery.id) }, retrying ? 'Ponawianie…' : 'Ponów wysyłkę'),
      h('h3', { className: 'rw-history-title' }, 'Historia prób'),
      selected.attempts.length ? h('ol', { className: 'rw-history' }, selected.attempts.map((attempt) => h('li', { key: attempt.id },
        h('div', { className: 'rw-attempt-head' }, h('strong', null, attempt.succeeded ? 'Dostarczono' : 'Nieudana próba'), h('span', null, formatDate(attempt.startedAt))),
        h('p', null, attempt.statusCode ? `HTTP ${attempt.statusCode}` : attempt.error || 'Brak odpowiedzi'),
        attempt.responseBody && h('pre', null, attempt.responseBody)))) : h('p', { className: 'rw-muted' }, 'Brak prób.')));
}

export default { register(app) { app.addMenuLink({ to: 'plugins/reliable-webhooks', icon: () => h('span', null, '↗'), intlLabel: { id: 'reliable-webhooks.name', defaultMessage: 'Niezawodne webhooki' }, Component: async () => ({ default: Page }), permissions: [{ action: 'plugin::reliable-webhooks.read', subject: null }] }); app.registerPlugin({ id: 'reliable-webhooks', name: 'Niezawodne webhooki' }); } };
