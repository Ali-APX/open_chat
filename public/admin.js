import { api,node } from './http.js';

const $ = id => document.getElementById(id);
const statuses = ['Pending','Under Review','Resolved','Rejected','Escalated'];
const format = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});

function showError(error) {
  $('admin-error').hidden = false;
  $('admin-error').textContent = error.message;
}
function action(label,fn) {
  const button = node('button','secondary',label);
  button.type = 'button';
  button.onclick = async () => {
    button.disabled = true;
    try {
      $('admin-error').hidden = true;
      await fn();
    } catch (error) { showError(error); }
    finally { button.disabled = false; }
  };
  return button;
}
function reportCard(report) {
  const row = node('article','admin-row');
  const select = node('select');
  select.setAttribute('aria-label','Report status');
  for (const status of statuses) select.append(node('option','',status));
  select.value = report.status;
  const buttons = node('div','chip-row');
  buttons.append(action('Save status',async () => {
    await api('/admin/reports/'+report.id,'PATCH',{ status:select.value });
    await dashboard();
  }));
  const label = report.suspended ? 'Restore account' : 'Suspend account';
  buttons.append(action(label,async () => {
    if (!confirm(label+' @'+report.username+'?')) return;
    await api('/admin/reports/'+report.id,'PATCH',{ status:select.value,suspended:!report.suspended });
    await dashboard();
  }));
  row.append(node('strong','','@'+report.username),node('small','',format.format(report.created)),node('p','',report.reason),select,buttons);
  return row;
}
async function dashboard() {
  const data = await api('/admin/dashboard');
  $('admin-login').hidden = true;
  $('dashboard').hidden = false;
  $('metrics').replaceChildren(...[
    ['Registered users',data.users],['Conversations',data.conversations],
    ['Messages',data.messages],['Pending reports',data.pending]
  ].map(([label,count]) => {
    const item = node('div','metric');
    item.append(node('strong','',String(count)),node('span','',label));
    return item;
  }));
  $('reports').replaceChildren(...(data.reports.length ? data.reports.map(reportCard) : [node('p','list-empty','No reports')]));
  $('audit').replaceChildren(...data.audit.map(entry => {
    const row = node('div','admin-row');
    row.append(node('strong','',entry.action),node('small','',format.format(entry.created)+' · '+entry.actor+(entry.target ? ' · '+entry.target : '')));
    return row;
  }));
}
$('admin-login').onsubmit = async event => {
  event.preventDefault();
  $('admin-error').hidden = true;
  const submit = event.target.querySelector('button');
  submit.disabled = true;
  try {
    await api('/admin/login','POST',Object.fromEntries(new FormData(event.target)));
    event.target.reset();
    await dashboard();
  } catch (error) { showError(error); }
  finally { submit.disabled = false; }
};
$('admin-logout').onclick = async () => {
  try {
    await api('/admin/logout','POST',{});
    location.reload();
  } catch (error) { showError(error); }
};
try { await dashboard(); }
catch (error) {
  $('admin-login').hidden = false;
  if (error.status !== 401) showError(error);
}
