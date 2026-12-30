/**
 * Browser half: the suite health card on the Plugins page.
 *
 * The card lives in the `plugins.bundle.config` slot, keyed by this bundle's package name, so it
 * renders on the plugin's own page under its description. It owns no host state: the health report
 * and the repair switch are fetched from the host half's routes, which is the only channel between
 * the halves.
 *
 * Three states are kept apart on purpose, because collapsing them is how a settings card lies:
 * `unavailable` (the host exposes no routes: a fresh install before a restart), `error` (a route
 * answered with a failure) and `ready`. Only `ready` draws a table; the other two explain
 * themselves in one line instead of showing an empty grid that reads as 'all clear'.
 *
 * The bundle is one self-contained file with NO top-level declarations: the loader evaluates each
 * bundle as its own classic script, so a top-level `const` in two plugins would collide in the
 * page's global lexical scope. Everything lives inside the factory closure.
 */
(globalThis as any).__ModuleLoader__.load({
  id: '@drscrewdriver/dsh-superagent-stack',
  factory(require: (specifier: string) => any) {
    const React = require('react')
    const h = React.createElement

    /** Package name: the slot key for `plugins.bundle.config` and the bundle id above. */
    const PACKAGE = '@drscrewdriver/dsh-superagent-stack'
    /** Locale namespace; the dictionaries below are the truth source for every card string. */
    const NS = 'superagentSuite'
    /** Route prefix registered by the host half (src/routes.ts). */
    const API = '/dsh-superagent'
    /** Style element id; distinct per style set, because a second insert under the same id is dropped. */
    const STYLE_ID = 'dsh-superagent-card'

    const CLASS = {
      card: 'dsh-sa-card',
      head: 'dsh-sa-head',
      title: 'dsh-sa-title',
      summary: 'dsh-sa-summary',
      meta: 'dsh-sa-meta',
      table: 'dsh-sa-table',
      row: 'dsh-sa-row',
      rowHead: 'dsh-sa-row-head',
      name: 'dsh-sa-name',
      role: 'dsh-sa-role',
      cell: 'dsh-sa-cell',
      muted: 'dsh-sa-muted',
      badge: 'dsh-sa-badge',
      badgeOk: 'dsh-sa-badge-ok',
      badgeWarn: 'dsh-sa-badge-warn',
      badgeFail: 'dsh-sa-badge-fail',
      badgeSkip: 'dsh-sa-badge-skip',
      actions: 'dsh-sa-actions',
      btn: 'dsh-sa-btn',
      btnPrimary: 'dsh-sa-btn-primary',
      btnOff: 'dsh-sa-btn-off',
      note: 'dsh-sa-note',
      noteWarn: 'dsh-sa-note-warn',
      error: 'dsh-sa-error',
      empty: 'dsh-sa-empty',
      settings: 'dsh-sa-settings',
      section: 'dsh-sa-section',
      sectionTitle: 'dsh-sa-section-title',
      grid: 'dsh-sa-grid',
      label: 'dsh-sa-label',
      input: 'dsh-sa-input',
      inline: 'dsh-sa-inline',
      history: 'dsh-sa-history',
    }

    /**
     * Card stylesheet. Colors are mixed from the inherited text color, so the card follows the host
     * theme (light and dark) without guessing theme token names.
     */
    const CARD_CSS = [
      '.dsh-sa-card{display:flex;flex-direction:column;gap:10px;padding:4px 0 8px;color:inherit;font-size:13px;line-height:1.5}',
      '.dsh-sa-head{display:flex;flex-direction:column;gap:2px}',
      '.dsh-sa-title{font-weight:600;font-size:13px}',
      '.dsh-sa-summary{font-variant-numeric:tabular-nums}',
      '.dsh-sa-meta{font-size:12px;opacity:.7;word-break:break-all}',
      '.dsh-sa-table{display:flex;flex-direction:column;border:1px solid color-mix(in srgb,currentColor 16%,transparent);border-radius:8px;overflow:hidden}',
      '.dsh-sa-row{display:grid;grid-template-columns:minmax(160px,2.2fr) 88px 84px 132px 96px;gap:8px;align-items:center;padding:7px 10px;border-top:1px solid color-mix(in srgb,currentColor 10%,transparent)}',
      '.dsh-sa-row:first-child{border-top:0}',
      '.dsh-sa-row-head{font-size:12px;opacity:.65;font-weight:600}',
      '.dsh-sa-name{display:flex;align-items:center;gap:8px;min-width:0}',
      '.dsh-sa-role{font-size:11px;opacity:.6;display:block}',
      '.dsh-sa-cell{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-sa-muted{opacity:.55}',
      '.dsh-sa-badge{display:inline-block;padding:0 6px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid currentColor}',
      '.dsh-sa-badge-ok{color:color-mix(in srgb,currentColor 55%,#2f9e44 45%)}',
      '.dsh-sa-badge-warn{color:color-mix(in srgb,currentColor 45%,#e08a00 55%)}',
      '.dsh-sa-badge-fail{color:color-mix(in srgb,currentColor 40%,#e03131 60%)}',
      '.dsh-sa-badge-skip{opacity:.55}',
      '.dsh-sa-actions{display:flex;gap:8px;justify-content:flex-end}',
      '.dsh-sa-btn{font:inherit;font-size:12px;padding:3px 10px;border-radius:6px;border:1px solid color-mix(in srgb,currentColor 28%,transparent);background:transparent;color:inherit;cursor:pointer}',
      '.dsh-sa-btn:hover:not(:disabled){border-color:color-mix(in srgb,currentColor 55%,transparent)}',
      '.dsh-sa-btn:disabled{opacity:.45;cursor:default}',
      '.dsh-sa-btn-primary{border-color:color-mix(in srgb,currentColor 55%,transparent);font-weight:600}',
      '.dsh-sa-btn-off{opacity:.45}',
      '.dsh-sa-note{font-size:12px;opacity:.75}',
      '.dsh-sa-note-warn{font-size:12px;color:color-mix(in srgb,currentColor 45%,#e08a00 55%)}',
      '.dsh-sa-error{font-size:12px;color:color-mix(in srgb,currentColor 40%,#e03131 60%)}',
      '.dsh-sa-empty{opacity:.7}',
      '.dsh-sa-settings{display:flex;flex-direction:column;gap:14px;padding-top:12px;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}',
      '.dsh-sa-section{display:flex;flex-direction:column;gap:8px}',
      '.dsh-sa-section-title{font-size:12px;font-weight:600;opacity:.8}',
      '.dsh-sa-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;align-items:end}',
      '.dsh-sa-label{display:flex;flex-direction:column;gap:2px;font-size:11px;opacity:.78}',
      '.dsh-sa-input{font:inherit;font-size:12px;width:100%;box-sizing:border-box;padding:3px 6px;border-radius:5px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:transparent;color:inherit}',
      '.dsh-sa-inline{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dsh-sa-history{display:flex;flex-direction:column;gap:4px;font-size:12px}',
    ].join('\n')

    /** Card copy in every shipped host language; `en` is the fallback for an unknown tag. */
    const DICTS: Record<string, Record<string, string>> = {
      en: { title: 'Super Agent suite', loading: 'Checking suite members...', unavailable: 'The host exposes no suite route yet. Restart the host after installing, then reopen this page.', error: 'Health check failed', summary: '{ok}/{total} ready - {warn} warn - {fail} fail', 'col.member': 'Member', 'col.installed': 'Installed', 'col.activated': 'Activated', 'col.version': 'Version', 'col.action': 'Action', 'state.yes': 'yes', 'state.no': 'no', 'state.current': 'current', 'state.outdated': 'update available', 'state.unknown': 'unknown', 'act.repair': 'Repair', 'act.repairAll': 'Repair all', 'act.repairing': 'Repairing...', 'note.restart': 'A repair changed the profile. Restart the host for it to take effect.', 'note.disabled': 'Repair is switched off. Enable exposeRepairTool in the plugin configuration to allow it.', 'note.repaired': 'Last repair', 'note.profile': 'Profile' },
      zh: { title: 'Super Agent 套装', loading: '正在体检套件成员…', unavailable: '宿主还没有暴露套件路由。安装后请重启宿主，再回到本页。', error: '体检失败', summary: '就绪 {ok}/{total} · 告警 {warn} · 失败 {fail}', 'col.member': '成员', 'col.installed': '已安装', 'col.activated': '已激活', 'col.version': '版本', 'col.action': '操作', 'state.yes': '是', 'state.no': '否', 'state.current': '最新', 'state.outdated': '有新版', 'state.unknown': '未知', 'act.repair': '修复', 'act.repairAll': '全部修复', 'act.repairing': '修复中…', 'note.restart': '本次修复改动了 profile，需要重启宿主后生效。', 'note.disabled': '修复开关处于关闭状态。在插件配置里打开 exposeRepairTool 后可用。', 'note.repaired': '本次修复', 'note.profile': '配置文件' },
      ja: { title: 'Super Agent スイート', loading: 'スイートのメンバーを確認しています…', unavailable: 'ホストがスイートのルートを公開していません。インストール後にホストを再起動し、このページを開き直してください。', error: 'ヘルスチェックに失敗しました', summary: '準備完了 {ok}/{total} · 警告 {warn} · 失敗 {fail}', 'col.member': 'メンバー', 'col.installed': 'インストール済み', 'col.activated': '有効化', 'col.version': 'バージョン', 'col.action': '操作', 'state.yes': 'はい', 'state.no': 'いいえ', 'state.current': '最新', 'state.outdated': '更新あり', 'state.unknown': '不明', 'act.repair': '修復', 'act.repairAll': 'すべて修復', 'act.repairing': '修復中…', 'note.restart': '修復でプロファイルが変更されました。反映にはホストの再起動が必要です。', 'note.disabled': '修復は無効です。プラグイン設定で exposeRepairTool を有効にしてください。', 'note.repaired': '今回の修復', 'note.profile': 'プロファイル' },
      ko: { title: 'Super Agent 모음', loading: '모음 구성원을 확인하는 중입니다…', unavailable: '호스트가 아직 모음 경로를 제공하지 않습니다. 설치 후 호스트를 다시 시작하고 이 페이지를 여십시오.', error: '상태 확인 실패', summary: '준비 {ok}/{total} · 경고 {warn} · 실패 {fail}', 'col.member': '구성원', 'col.installed': '설치됨', 'col.activated': '활성화', 'col.version': '버전', 'col.action': '작업', 'state.yes': '예', 'state.no': '아니오', 'state.current': '최신', 'state.outdated': '업데이트 있음', 'state.unknown': '알 수 없음', 'act.repair': '복구', 'act.repairAll': '모두 복구', 'act.repairing': '복구 중…', 'note.restart': '복구로 프로필이 바뀌었습니다. 적용하려면 호스트를 다시 시작하십시오.', 'note.disabled': '복구가 꺼져 있습니다. 플러그인 설정에서 exposeRepairTool 을 켜십시오.', 'note.repaired': '이번 복구', 'note.profile': '프로필' },
      fr: { title: 'Suite Super Agent', loading: 'Vérification des membres de la suite…', unavailable: "L'hôte n'expose pas encore les routes de la suite. Redémarrez l'hôte après l'installation, puis rouvrez cette page.", error: 'Échec du contrôle de santé', summary: 'Prêts {ok}/{total} · alertes {warn} · échecs {fail}', 'col.member': 'Membre', 'col.installed': 'Installé', 'col.activated': 'Activé', 'col.version': 'Version', 'col.action': 'Action', 'state.yes': 'oui', 'state.no': 'non', 'state.current': 'à jour', 'state.outdated': 'mise à jour disponible', 'state.unknown': 'inconnu', 'act.repair': 'Réparer', 'act.repairAll': 'Tout réparer', 'act.repairing': 'Réparation…', 'note.restart': "Une réparation a modifié le profil. Redémarrez l'hôte pour l'appliquer.", 'note.disabled': 'La réparation est désactivée. Activez exposeRepairTool dans la configuration du plugin.', 'note.repaired': 'Dernière réparation', 'note.profile': 'Profil' },
      de: { title: 'Super-Agent-Suite', loading: 'Suite-Mitglieder werden geprüft…', unavailable: 'Der Host stellt noch keine Suite-Routen bereit. Starten Sie den Host nach der Installation neu und öffnen Sie diese Seite erneut.', error: 'Zustandsprüfung fehlgeschlagen', summary: 'Bereit {ok}/{total} · Warnungen {warn} · Fehler {fail}', 'col.member': 'Mitglied', 'col.installed': 'Installiert', 'col.activated': 'Aktiviert', 'col.version': 'Version', 'col.action': 'Aktion', 'state.yes': 'ja', 'state.no': 'nein', 'state.current': 'aktuell', 'state.outdated': 'Update verfügbar', 'state.unknown': 'unbekannt', 'act.repair': 'Reparieren', 'act.repairAll': 'Alle reparieren', 'act.repairing': 'Reparatur läuft…', 'note.restart': 'Eine Reparatur hat das Profil geändert. Starten Sie den Host neu, damit sie wirkt.', 'note.disabled': 'Reparatur ist ausgeschaltet. Aktivieren Sie exposeRepairTool in der Plugin-Konfiguration.', 'note.repaired': 'Letzte Reparatur', 'note.profile': 'Profil' },
      it: { title: 'Suite Super Agent', loading: 'Verifica dei membri della suite…', unavailable: "L'host non espone ancora le rotte della suite. Riavvia l'host dopo l'installazione e riapri questa pagina.", error: 'Controllo di stato non riuscito', summary: 'Pronti {ok}/{total} · avvisi {warn} · errori {fail}', 'col.member': 'Membro', 'col.installed': 'Installato', 'col.activated': 'Attivato', 'col.version': 'Versione', 'col.action': 'Azione', 'state.yes': 'sì', 'state.no': 'no', 'state.current': 'aggiornato', 'state.outdated': 'aggiornamento disponibile', 'state.unknown': 'sconosciuto', 'act.repair': 'Ripara', 'act.repairAll': 'Ripara tutto', 'act.repairing': 'Riparazione…', 'note.restart': "Una riparazione ha modificato il profilo. Riavvia l'host per applicarla.", 'note.disabled': 'La riparazione è disattivata. Attiva exposeRepairTool nella configurazione del plugin.', 'note.repaired': 'Ultima riparazione', 'note.profile': 'Profilo' },
      ru: { title: 'Набор Super Agent', loading: 'Проверка участников набора…', unavailable: 'Хост пока не предоставляет маршруты набора. Перезапустите хост после установки и откройте эту страницу снова.', error: 'Проверка состояния не удалась', summary: 'Готово {ok}/{total} · предупреждений {warn} · ошибок {fail}', 'col.member': 'Участник', 'col.installed': 'Установлен', 'col.activated': 'Активирован', 'col.version': 'Версия', 'col.action': 'Действие', 'state.yes': 'да', 'state.no': 'нет', 'state.current': 'актуальна', 'state.outdated': 'есть обновление', 'state.unknown': 'неизвестно', 'act.repair': 'Исправить', 'act.repairAll': 'Исправить все', 'act.repairing': 'Исправление…', 'note.restart': 'Исправление изменило профиль. Перезапустите хост, чтобы оно вступило в силу.', 'note.disabled': 'Исправление выключено. Включите exposeRepairTool в настройках плагина.', 'note.repaired': 'Последнее исправление', 'note.profile': 'Профиль' },
      es: { title: 'Suite Super Agent', loading: 'Comprobando los miembros de la suite…', unavailable: 'El host aún no expone las rutas de la suite. Reinicia el host tras instalarlo y vuelve a abrir esta página.', error: 'Falló la comprobación de estado', summary: 'Listos {ok}/{total} · avisos {warn} · fallos {fail}', 'col.member': 'Miembro', 'col.installed': 'Instalado', 'col.activated': 'Activado', 'col.version': 'Versión', 'col.action': 'Acción', 'state.yes': 'sí', 'state.no': 'no', 'state.current': 'al día', 'state.outdated': 'actualización disponible', 'state.unknown': 'desconocido', 'act.repair': 'Reparar', 'act.repairAll': 'Reparar todo', 'act.repairing': 'Reparando…', 'note.restart': 'Una reparación modificó el perfil. Reinicia el host para que surta efecto.', 'note.disabled': 'La reparación está desactivada. Activa exposeRepairTool en la configuración del plugin.', 'note.repaired': 'Última reparación', 'note.profile': 'Perfil' },
      pt: { title: 'Suíte Super Agent', loading: 'Verificando os membros da suíte…', unavailable: 'O host ainda não expõe as rotas da suíte. Reinicie o host após a instalação e reabra esta página.', error: 'Falha na verificação de estado', summary: 'Prontos {ok}/{total} · avisos {warn} · falhas {fail}', 'col.member': 'Membro', 'col.installed': 'Instalado', 'col.activated': 'Ativado', 'col.version': 'Versão', 'col.action': 'Ação', 'state.yes': 'sim', 'state.no': 'não', 'state.current': 'atualizado', 'state.outdated': 'atualização disponível', 'state.unknown': 'desconhecido', 'act.repair': 'Reparar', 'act.repairAll': 'Reparar tudo', 'act.repairing': 'Reparando…', 'note.restart': 'Uma reparação alterou o perfil. Reinicie o host para aplicá-la.', 'note.disabled': 'A reparação está desativada. Ative exposeRepairTool na configuração do plugin.', 'note.repaired': 'Última reparação', 'note.profile': 'Perfil' },
    }

    // Settings-panel copy is kept separately so the long legacy dictionaries stay readable.
    const EXTRA: Record<string, Record<string, string>> = {
      en: {
        'set.auto': 'Auto update', 'set.enabled': 'Enabled', 'set.dryRun': 'Dry run',
        'set.interval': 'Interval (min)', 'set.releaseAge': 'Release age (h)', 'set.idle': 'Idle (min)',
        'set.overrides': 'Per-member overrides', 'set.channel': 'Channel', 'set.pin': 'Pin (exact)', 'set.save': 'Save', 'set.saved': 'Saved',
        'set.rollback': 'Rollback history', 'set.none': 'No snapshots yet', 'set.rollbackRun': 'Rollback',
        'set.rollbackOff': 'Enable exposeRollbackTool to restore snapshots from this card.',
      },
      zh: {
        'set.auto': '自动更新', 'set.enabled': '启用', 'set.dryRun': '仅预演',
        'set.interval': '间隔（分钟）', 'set.releaseAge': '发布龄（小时）', 'set.idle': '空闲窗（分钟）',
        'set.overrides': '逐成员覆盖', 'set.channel': '通道', 'set.pin': '上限版本（精确）', 'set.save': '保存', 'set.saved': '已保存',
        'set.rollback': '回滚历史', 'set.none': '还没有快照', 'set.rollbackRun': '回滚',
        'set.rollbackOff': '打开 exposeRollbackTool 后才能从本卡恢复快照。',
      },
    }
    for (const language of Object.keys(DICTS)) Object.assign(DICTS[language], EXTRA[language] || EXTRA.en)

    /** Replace {name} placeholders; an unknown placeholder stays visible instead of being dropped. */
    function format(template: string, values: Record<string, unknown>): string {
      return template.replace(/\{(\w+)\}/g, (match, key) => (values[key] === undefined ? match : String(values[key])))
    }

    /** The English dictionary, used when the locale service is absent. */
    function fallbackT(key: string): string {
      const table = DICTS.en as Record<string, string>
      return table[key] === undefined ? key : table[key]
    }

    /** Insert the stylesheet once per page; a second insert under the same id is a no-op. */
    function ensureStyle(): void {
      const g = globalThis as any
      const doc = g.document
      if (doc === undefined || doc.head === undefined) return
      if (doc.getElementById(STYLE_ID) !== null) return
      const style = doc.createElement('style')
      style.id = STYLE_ID
      style.setAttribute('data-plugin', PACKAGE)
      style.textContent = CARD_CSS
      doc.head.appendChild(style)
    }

    /** Call one route and parse its JSON answer; a non-2xx answer becomes a thrown Error. */
    async function requestJson(path: string, init?: Record<string, unknown>): Promise<any> {
      const g = globalThis as any
      const response = await g.fetch(API + path, Object.assign({ credentials: 'same-origin' }, init))
      let body: any
      try { body = await response.json() } catch { body = undefined }
      if (response.ok !== true) {
        const detail = body !== undefined && body.error !== undefined ? String(body.error) : 'HTTP ' + String(response.status)
        const error = new Error(detail) as any
        error.status = response.status
        throw error
      }
      return body
    }

    /** Read the status route's answer as card state. */
    async function readStatus(): Promise<any> {
      const payload = await requestJson('/status', { method: 'GET' })
      if (payload === undefined || payload.ok !== true || payload.report === undefined) {
        throw new Error(payload !== undefined && payload.error !== undefined ? String(payload.error) : 'empty status payload')
      }
      return payload
    }

    /** Tier -> badge class; an unknown tier renders the neutral badge rather than a guessed one. */
    function badgeClass(tier: string): string {
      if (tier === 'ok') return CLASS.badge + ' ' + CLASS.badgeOk
      if (tier === 'warn') return CLASS.badge + ' ' + CLASS.badgeWarn
      if (tier === 'fail') return CLASS.badge + ' ' + CLASS.badgeFail
      return CLASS.badge + ' ' + CLASS.badgeSkip
    }

    /** One cell of the table body. */
    function cell(key: string, content: any, extra?: string): any {
      return h('div', { key, className: extra === undefined ? CLASS.cell : CLASS.cell + ' ' + extra }, content)
    }

    /** The header row; `key` is not needed because the row order is fixed. */
    function headRow(t: (key: string) => string): any {
      return h('div', { className: CLASS.row + ' ' + CLASS.rowHead }, [
        h('div', { key: 'member' }, t('col.member')),
        h('div', { key: 'installed' }, t('col.installed')),
        h('div', { key: 'activated' }, t('col.activated')),
        h('div', { key: 'version' }, t('col.version')),
        h('div', { key: 'action' }, t('col.action')),
      ])
    }

    /** One member row: tier badge, three verdicts, and the repair control when the row is actionable. */
    function memberRow(member: any, t: (key: string) => string, options: { disabled: boolean; busy: string; onRepair: (name: string) => void }): any {
      const installed = member.installed === true
      const version = installed && member.installedVersion !== undefined ? String(member.installedVersion) : t('state.no')
      const activated = member.activated === true ? t('state.yes') : t('state.no')
      let versionCell: any = h('span', { className: CLASS.muted }, t('state.unknown'))
      if (installed) {
        if (member.latest === undefined) {
          versionCell = h('span', null, String(member.installedVersion === undefined ? '-' : member.installedVersion))
        } else if (String(member.latest) === String(member.installedVersion)) {
          versionCell = h('span', null, String(member.installedVersion) + ' · ' + t('state.current'))
        } else {
          versionCell = h('span', null, String(member.installedVersion) + ' -> ' + String(member.latest))
        }
      }
      const actionable = member.tier === 'warn' || member.tier === 'fail'
      const label = options.busy === member.name ? t('act.repairing') : t('act.repair')
      const actionCell = actionable
        ? h('button', { type: 'button', className: CLASS.btn, disabled: options.disabled || options.busy !== '', onClick: () => options.onRepair(String(member.name)) }, label)
        : h('span', { className: CLASS.muted }, '-')
      return h('div', { key: String(member.name), className: CLASS.row }, [
        h('div', { key: 'name', className: CLASS.name }, [
          h('span', { key: 'badge', className: badgeClass(String(member.tier)) }, String(member.tier)),
          h('span', { key: 'label', style: { minWidth: 0 } }, [
            h('div', { key: 'pkg' }, String(member.name)),
            h('span', { key: 'role', className: CLASS.role }, String(member.role)),
          ]),
        ]),
        cell('installed', version, installed ? undefined : CLASS.muted),
        cell('activated', activated, member.activated === true ? undefined : CLASS.muted),
        cell('version', versionCell),
        cell('action', actionCell),
      ])
    }

    /**
     * The card itself. Kept a plain function component so the slot can hand it `view`/`form` props
     * it does not need: the health table is the same on the page and in a summary one-liner.
     */
    function SuiteCard(props: any) {
      const t: (key: string) => string = props !== undefined && typeof props.t === 'function' ? props.t : fallbackT
      const [state, setState] = React.useState({ phase: 'loading', report: null, repairEnabled: true, error: '' })
      const [busy, setBusy] = React.useState('')
      const [note, setNote] = React.useState('')
      const [auto, setAuto] = React.useState(null)
      const [override, setOverride] = React.useState(null)
      const [snaps, setSnaps] = React.useState([])
      const [rollbackEnabled, setRollbackEnabled] = React.useState(false)

      const load = React.useCallback(async () => {
        try {
          const payload = await readStatus()
          setState({ phase: 'ready', report: payload.report, repairEnabled: payload.repairEnabled !== false, error: '' })
          const au = payload.autoUpdate
          const policy = au !== undefined && au !== null && au.policy !== undefined ? au.policy : null
          setAuto(policy === null ? null : {
            allowAutoUpdate: policy.allowAutoUpdate === true,
            dryRun: policy.dryRun !== false,
            checkIntervalMinutes: String(policy.checkIntervalMinutes === undefined ? 1440 : policy.checkIntervalMinutes),
            minimumReleaseAgeHours: String(policy.minimumReleaseAgeHours === undefined ? 24 : policy.minimumReleaseAgeHours),
            idleWindowMinutes: String(policy.idleWindowMinutes === undefined ? 5 : policy.idleWindowMinutes),
          })
          const ov = payload.overrides
          const channels: Record<string, string> = {}
          const pins: Record<string, string> = {}
          for (const member of payload.report.members) {
            const name = String(member.name)
            channels[name] = ov !== undefined && ov !== null && ov.perMemberChannel !== undefined && ov.perMemberChannel[name] !== undefined ? String(ov.perMemberChannel[name]) : ''
            pins[name] = ov !== undefined && ov !== null && ov.perMemberPin !== undefined && ov.perMemberPin[name] !== undefined ? String(ov.perMemberPin[name]) : ''
          }
          setOverride(ov === undefined && au === undefined ? null : { channels, pins })
          setSnaps(au !== undefined && au !== null && Array.isArray(au.snapshots) ? au.snapshots : [])
          setRollbackEnabled(payload.rollbackEnabled === true)
        } catch (error: any) {
          const status = error !== undefined && error !== null ? error.status : undefined
          const message = error !== undefined && error !== null && error.message !== undefined ? String(error.message) : String(error)
          setState({ phase: status === 404 ? 'unavailable' : 'error', report: null, repairEnabled: false, error: message })
        }
      }, [])

      React.useEffect(() => {
        let alive = true
        ;(async () => { if (alive) await load() })()
        return () => { alive = false }
      }, [load])

      const repair = React.useCallback(async (names: string[]) => {
        setBusy(names.length === 1 ? names[0] : 'all')
        setNote('')
        try {
          const payload = await requestJson('/repair', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ members: names }),
          })
          const results = payload !== undefined && Array.isArray(payload.results) ? payload.results : []
          const parts = results.map((entry: any) => (entry !== undefined && entry.ok === true ? 'ok ' : 'fail ') + String(entry !== undefined ? entry.member : '?'))
          let text = t('note.repaired') + ': ' + (parts.length === 0 ? '-' : parts.join(', '))
          if (payload !== undefined && payload.restartRequired === true) text = text + ' · ' + t('note.restart')
          setNote(text)
          await load()
        } catch (error: any) {
          setNote(t('error') + ': ' + String(error !== undefined && error.message !== undefined ? error.message : error))
        } finally {
          setBusy('')
        }
      }, [load, t])

      const saveAuto = React.useCallback(async () => {
        if (auto === null) return
        setBusy('auto-save')
        setNote('')
        try {
          const payload = await requestJson('/auto-update', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ policy: {
              allowAutoUpdate: auto.allowAutoUpdate === true, dryRun: auto.dryRun !== false,
              checkIntervalMinutes: Number(auto.checkIntervalMinutes),
              minimumReleaseAgeHours: Number(auto.minimumReleaseAgeHours),
              idleWindowMinutes: Number(auto.idleWindowMinutes),
            } }),
          })
          if (payload === undefined || payload.ok !== true) throw new Error(payload !== undefined && (payload.refused || payload.error) ? String(payload.refused || payload.error) : 'save failed')
          setNote(t('set.saved'))
          await load()
        } catch (error: any) {
          setNote(t('error') + ': ' + String(error !== undefined && error.message !== undefined ? error.message : error))
        } finally { setBusy('') }
      }, [auto, load, t])

      const saveOverrides = React.useCallback(async () => {
        if (override === null) return
        setBusy('override-save')
        setNote('')
        try {
          const perMemberChannel: Record<string, string> = {}
          const perMemberPin: Record<string, string> = {}
          for (const name of Object.keys(override.channels)) {
            const channel = String(override.channels[name] || '').trim()
            if (channel !== '') perMemberChannel[name] = channel
          }
          for (const name of Object.keys(override.pins)) {
            const pin = String(override.pins[name] || '').trim()
            if (pin !== '') perMemberPin[name] = pin
          }
          const payload = await requestJson('/overrides', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ perMemberChannel, perMemberPin }),
          })
          if (payload === undefined || payload.ok !== true) throw new Error(payload !== undefined && (payload.refused || payload.error) ? String(payload.refused || payload.error) : 'save failed')
          setNote(t('set.saved'))
          await load()
        } catch (error: any) {
          setNote(t('error') + ': ' + String(error !== undefined && error.message !== undefined ? error.message : error))
        } finally { setBusy('') }
      }, [override, load, t])

      const rollback = React.useCallback(async (snapshotId: string) => {
        setBusy('rollback:' + snapshotId)
        setNote('')
        try {
          const payload = await requestJson('/rollback', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ snapshotId }),
          })
          if (payload === undefined || payload.ok !== true) throw new Error(payload !== undefined && payload.error !== undefined ? String(payload.error && payload.error.message ? payload.error.message : payload.error) : 'rollback failed')
          setNote(t('set.saved'))
          await load()
        } catch (error: any) {
          setNote(t('error') + ': ' + String(error !== undefined && error.message !== undefined ? error.message : error))
        } finally { setBusy('') }
      }, [load, t])

      if (state.phase === 'loading') {
        return h('div', { className: CLASS.card }, h('div', { key: 'loading', className: CLASS.empty }, t('loading')))
      }
      if (state.phase === 'unavailable') {
        return h('div', { className: CLASS.card }, h('div', { key: 'unavailable', className: CLASS.note }, t('unavailable')))
      }
      if (state.phase === 'error') {
        return h('div', { className: CLASS.card }, h('div', { key: 'error', className: CLASS.error }, t('error') + ': ' + state.error))
      }

      const report = state.report
      const summary = report.summary
      const disabled = state.repairEnabled !== true || busy !== ''
      const rows = [headRow(t)]
      for (const member of report.members) {
        rows.push(memberRow(member, t, { disabled, busy, onRepair: name => { repair([name]) } }))
      }
      const actionableCount = report.members.filter((member: any) => member.tier === 'warn' || member.tier === 'fail').length
      const summaryLine = format(t('summary'), { ok: summary.ok, total: summary.total, warn: summary.warn, fail: summary.fail })
      const settingsBlocks: any[] = []
      if (auto !== null) {
        settingsBlocks.push(h('div', { key: 'auto', className: CLASS.section }, [
          h('div', { key: 't', className: CLASS.sectionTitle }, t('set.auto')),
          h('div', { key: 'g', className: CLASS.grid }, [
            h('label', { key: 'en', className: CLASS.label }, [t('set.enabled'), h('input', { key: 'i', type: 'checkbox', checked: auto.allowAutoUpdate === true, disabled: busy !== '', onChange: (e: any) => setAuto({ ...auto, allowAutoUpdate: e.target.checked === true }) })]),
            h('label', { key: 'dr', className: CLASS.label }, [t('set.dryRun'), h('input', { key: 'i', type: 'checkbox', checked: auto.dryRun !== false, disabled: busy !== '', onChange: (e: any) => setAuto({ ...auto, dryRun: e.target.checked === true }) })]),
            h('label', { key: 'iv', className: CLASS.label }, [t('set.interval'), h('input', { key: 'i', className: CLASS.input, type: 'number', min: 1, max: 1440, value: auto.checkIntervalMinutes, disabled: busy !== '', onChange: (e: any) => setAuto({ ...auto, checkIntervalMinutes: e.target.value }) })]),
            h('label', { key: 'ra', className: CLASS.label }, [t('set.releaseAge'), h('input', { key: 'i', className: CLASS.input, type: 'number', min: 0, max: 8760, value: auto.minimumReleaseAgeHours, disabled: busy !== '', onChange: (e: any) => setAuto({ ...auto, minimumReleaseAgeHours: e.target.value }) })]),
            h('label', { key: 'id', className: CLASS.label }, [t('set.idle'), h('input', { key: 'i', className: CLASS.input, type: 'number', min: 1, max: 1440, value: auto.idleWindowMinutes, disabled: busy !== '', onChange: (e: any) => setAuto({ ...auto, idleWindowMinutes: e.target.value }) })]),
          ]),
          h('div', { key: 'a', className: CLASS.inline }, [h('button', { key: 'b', type: 'button', className: CLASS.btn, disabled: busy !== '', onClick: saveAuto }, t('set.save'))]),
        ]))
      }
      if (override !== null) {
        const overrideRows: any[] = []
        for (const member of report.members) {
          const name = String(member.name)
          overrideRows.push(h('div', { key: name, className: CLASS.grid }, [
            h('div', { key: 'n', className: CLASS.label }, name),
            h('label', { key: 'c', className: CLASS.label }, [t('set.channel'), h('input', { key: 'i', className: CLASS.input, type: 'text', value: override.channels[name] || '', disabled: busy !== '', onChange: (e: any) => setOverride({ ...override, channels: { ...override.channels, [name]: e.target.value } }) })]),
            h('label', { key: 'p', className: CLASS.label }, [t('set.pin'), h('input', { key: 'i', className: CLASS.input, type: 'text', value: override.pins[name] || '', disabled: busy !== '', onChange: (e: any) => setOverride({ ...override, pins: { ...override.pins, [name]: e.target.value } }) })]),
          ]))
        }
        settingsBlocks.push(h('div', { key: 'override', className: CLASS.section }, [
          h('div', { key: 't', className: CLASS.sectionTitle }, t('set.overrides')),
          ...overrideRows,
          h('div', { key: 'a', className: CLASS.inline }, [h('button', { key: 'b', type: 'button', className: CLASS.btn, disabled: busy !== '', onClick: saveOverrides }, t('set.save'))]),
        ]))
      }
      settingsBlocks.push(h('div', { key: 'history', className: CLASS.section }, [
        h('div', { key: 't', className: CLASS.sectionTitle }, t('set.rollback')),
        snaps.length === 0
          ? h('div', { key: 'none', className: CLASS.note }, t('set.none'))
          : h('div', { key: 'list', className: CLASS.history }, snaps.map((snapshot: any) => h('div', { key: String(snapshot.id), className: CLASS.inline }, [
            h('span', { key: 'l' }, String(snapshot.id) + ' · ' + String(snapshot.createdAt)),
            rollbackEnabled ? h('button', { key: 'r', type: 'button', className: CLASS.btn, disabled: busy !== '', onClick: () => { rollback(String(snapshot.id)) } }, t('set.rollbackRun')) : null,
          ]))),
        rollbackEnabled ? null : h('div', { key: 'off', className: CLASS.note }, t('set.rollbackOff')),
      ]))

      return h('div', { className: CLASS.card }, [
        h('div', { key: 'head', className: CLASS.head }, [
          h('div', { key: 'title', className: CLASS.title }, t('title')),
          h('div', { key: 'summary', className: CLASS.summary }, summaryLine + ' · ' + String(summary.readyText)),
          h('div', { key: 'meta', className: CLASS.meta }, t('note.profile') + ': ' + String(report.profileName) + ' · ' + String(report.profileDir)),
        ]),
        h('div', { key: 'table', className: CLASS.table }, rows),
        state.repairEnabled !== true
          ? h('div', { key: 'off', className: CLASS.noteWarn }, t('note.disabled'))
          : null,
        note === '' ? null : h('div', { key: 'note', className: CLASS.note }, note),
        h('div', { key: 'actions', className: CLASS.actions }, [
          h('button', {
            key: 'all',
            type: 'button',
            className: disabled || actionableCount === 0 ? CLASS.btn + ' ' + CLASS.btnPrimary + ' ' + CLASS.btnOff : CLASS.btn + ' ' + CLASS.btnPrimary,
            disabled: disabled || actionableCount === 0,
            onClick: () => { repair([]) },
          }, busy === 'all' ? t('act.repairing') : t('act.repairAll')),
        ]),
        settingsBlocks.length === 0 ? null : h('div', { key: 'settings', className: CLASS.settings }, settingsBlocks),
      ])
    }

    /** Services this bundle needs before `apply`; both exist on every host in the declared range. */
    const inject = ['slots', 'locale']

    /** Soft read: an undeclared service read throws under the strict proxy, and absence is normal here. */
    function readService(ctx: any, name: string): any {
      try {
        if (typeof ctx.get !== 'function') return undefined
        return ctx.get(name)
      } catch { return undefined }
    }

    /**
     * Register the card. The slot registration happens at apply time (never inside a later
     * callback): the Plugins page resolves `plugins.bundle.config` entries when it opens the page.
     *
     * @param ctx - client context carrying `slots` and `locale`.
     */
    function apply(ctx: any): void {
      ensureStyle()
      let t: (key: string) => string = fallbackT
      const locale = readService(ctx, 'locale')
      if (locale !== undefined) {
        try {
          if (typeof locale.register === 'function') locale.register(NS, DICTS)
          if (typeof locale.bind === 'function') {
            const bound = locale.bind(NS)
            if (typeof bound === 'function') t = (key: string) => bound(key)
          }
        } catch { t = fallbackT }
      }
      const slots = readService(ctx, 'slots')
      if (slots === undefined || typeof slots.register !== 'function' || typeof slots.inject !== 'function') return
      slots.inject('plugins.bundle.config', () => slots.register(
        { name: 'plugins.bundle.config', key: PACKAGE, inject: () => ({ t }) },
        SuiteCard,
      ))
    }

    return { apply, inject, CARD_CSS, CLASS }
  },
})
