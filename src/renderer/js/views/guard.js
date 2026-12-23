import { icon } from '../icons.js';
import { esc, avatarHtml, plural } from '../utils.js';

let bound = null;

function cardHtml(ctx, account) {
  return `
    <article class="guard-card" data-guard-card="${esc(account.id)}">
      <div class="guard-card-head">
        ${avatarHtml(account, 'md')}
        <div class="guard-card-head-info">
          <div class="guard-card-name">${esc(account.persona || account.login)}</div>
          <div class="guard-card-login">@${esc(account.login)}${account.steamId64 ? ` · ${esc(account.steamId64)}` : ''}</div>
        </div>
        <div class="badges">
          ${account.hasIdentitySecret ? `<span class="badge badge-purple">${icon('key', 11)} SDA</span>` : `<span class="badge badge-orange">TOTP</span>`}
          ${account.isCurrent ? `<span class="badge badge-success">${stateIsRunning(ctx) ? 'В Steam' : 'Последний вход'}</span>` : ''}
        </div>
      </div>
      <div class="guard-card-panel">
        <div class="guard-panel-head">
          <div class="guard-panel-title">${icon('shield-check', 13)} Код подтверждения</div>
          <div class="guard-panel-status">обновляется каждые 30 сек</div>
        </div>
        ${ctx.guard.liveHtml(account.id)}
      </div>
      <div class="guard-card-actions">
        <button class="btn btn-primary btn-sm" type="button" data-action="copy-guard" data-id="${esc(account.id)}">${icon('copy', 14)} Копировать код</button>
        <button class="btn btn-secondary btn-sm" type="button" data-action="switch" data-id="${esc(account.id)}">${icon('login', 14)} Войти</button>
        <button class="icon-btn icon-btn-bordered icon-btn-sm" type="button" data-action="open-detail" data-id="${esc(account.id)}" title="Открыть карточку аккаунта" aria-label="Открыть карточку аккаунта">${icon('arrow-up-right', 15)}</button>
      </div>
      <div class="guard-card-meta">
        <span>${icon('key', 12)} ${account.hasIdentitySecret ? 'shared_secret + identity_secret' : 'shared_secret'}</span>
        <span>${icon('file-text', 12)} ${account.inlineMaFile ? 'maFile встроен в аккаунт' : account.hasMfaFile ? 'maFile привязан' : 'секрет из строки аккаунта'}</span>
      </div>
    </article>`;
}

function stateIsRunning(ctx) {
  return Boolean(ctx.state.steam?.running);
}

function contentHtml(ctx) {
  const { state } = ctx;
  const accounts = state.accounts;
  const withGuard = accounts.filter((account) => account.guardReady);
  const withoutGuard = accounts.filter((account) => !account.guardReady);

  if (accounts.length === 0) {
    return `
      <div class="card">
        <div class="empty-state">
          <div class="confirm-icon" style="background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-text);width:58px;height:58px;border-radius:17px">${icon('shield-check', 28)}</div>
          <div class="empty-title">Steam Guard пока не настроен</div>
          <div class="empty-text">Добавьте аккаунты с shared_secret или загрузите .maFile от Steam Desktop Authenticator — приложение начнёт генерировать коды подтверждения прямо здесь.</div>
          <div class="empty-actions">
            <button class="btn btn-primary" type="button" data-action="go-import">${icon('download', 16)} Импортировать SDA / аккаунты</button>
            <button class="btn btn-secondary" type="button" data-action="add-account">${icon('plus', 16)} Добавить аккаунт</button>
          </div>
        </div>
      </div>`;
  }

  const cards = withGuard.map((account) => cardHtml(ctx, account)).join('');
  let html = '';
  if (withGuard.length) {
    html += `<div class="guard-grid" id="guard-grid">${cards}</div>`;
  } else {
    html += `
      <div class="card">
        <div class="empty-state compact">
          <div class="confirm-icon" style="background:var(--accent-soft);border-color:var(--accent-border);color:var(--accent-text)">${icon('shield', 24)}</div>
          <div class="empty-title">Ни у одного аккаунта нет Steam Guard</div>
          <div class="empty-text">Загрузите .maFile для аккаунта из списка ниже или импортируйте maFiles целиком — shared_secret и identity_secret подтянутся автоматически.</div>
          <div class="empty-actions"><button class="btn btn-secondary" type="button" data-action="go-import">${icon('upload', 15)} Загрузить maFiles</button></div>
        </div>
      </div>`;
  }

  if (withoutGuard.length) {
    html += `
      <section class="guard-missing-section">
        <div class="drawer-section-head" style="padding:0 2px 8px">
          <div class="drawer-section-title">Без Steam Guard · ${withoutGuard.length}</div>
          <div class="drawer-section-count">${withGuard.length} из ${accounts.length} ${plural(accounts.length, 'аккаунта', 'аккаунтов', 'аккаунтов')} с кодами</div>
        </div>
        <div class="card guard-missing-list">
          ${withoutGuard.map((account) => `
            <div class="guard-row">
              ${avatarHtml(account, 'sm')}
              <div class="guard-row-info">
                <div class="guard-row-name">${esc(account.persona || account.login)}</div>
                <div class="guard-row-sub">@${esc(account.login)} · ${account.hasMfaFile ? 'maFile указан, но shared_secret не распознан' : 'нет shared_secret — коды недоступны'}</div>
              </div>
              <button class="btn btn-sm btn-secondary" type="button" data-action="load-mafile" data-id="${esc(account.id)}">${icon('upload', 14)} Загрузить .maFile</button>
            </div>`).join('')}
        </div>
      </section>`;
  }
  return html;
}

function render(ctx) {
  return `
    <div class="page-head">
      <div class="page-head-main">
        <div class="breadcrumb"><span>Личный кабинет</span><span class="sep">/</span><b>Steam Guard</b></div>
        <h1 class="page-title">Steam Guard</h1>
        <p class="page-sub">Живые коды подтверждения из shared_secret и maFile. Коды генерируются локально по алгоритму Steam TOTP и обновляются каждые 30 секунд.</p>
      </div>
      <div class="page-actions">
        <button class="btn btn-primary" type="button" data-action="go-import">${icon('download', 16)} Импортировать maFiles</button>
      </div>
    </div>

    <div class="banner">
      ${icon('shield-check', 17)}
      <div><b>Steam Guard работает офлайн.</b> Коды считаются из shared_secret прямо на этом компьютере и никуда не отправляются. Если у аккаунта ещё нет секрета, загрузите .maFile или импортируйте папку maFiles.</div>
    </div>

    <div id="guard-content">${contentHtml(ctx)}</div>
  `;
}

function ensureVisible(ctx) {
  for (const account of ctx.state.accounts) {
    if (account.guardReady) {
      ctx.guard.ensure(account.id).then(() => ctx.guard.updateDom(account.id));
    }
  }
  ctx.guard.updateDom();
}

function refresh(ctx) {
  const container = document.getElementById('guard-content');
  if (!container) return;
  container.innerHTML = contentHtml(ctx);
  ensureVisible(ctx);
}

function onClick(ctx, event) {
  const link = event.target.closest('[data-link-url]');
  if (link) { ctx.openExternal(link.dataset.linkUrl); return; }
  const btn = event.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const id = btn.dataset.id;
  if (action === 'copy-guard') ctx.guard.copy(id);
  else if (action === 'switch') ctx.switchAccount(id);
  else if (action === 'open-detail') { ctx.navigate('accounts'); setTimeout(() => ctx.openDetail(id), 30); }
  else if (action === 'load-mafile') ctx.loadMaFile(id);
  else if (action === 'go-import') ctx.navigate('import');
  else if (action === 'add-account') ctx.openAccountModal('create');
}

function mount(ctx) {
  ensureVisible(ctx);
  const view = document.getElementById('view');
  if (!view) return;
  const handler = (event) => onClick(ctx, event);
  view.addEventListener('click', handler);
  bound = { view, handler };
}

function update(ctx) {
  refresh(ctx);
}

function destroy() {
  if (!bound) return;
  bound.view.removeEventListener('click', bound.handler);
  bound = null;
}

export const guardView = { render, mount, update, destroy };
