window.__ModuleLoader__.load({
  id: 'dsh-dev-worker-mesh',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React
    const ENDPOINT = 'dsh-dev-worker-mesh'
    const PANEL_ID = 'dev-worker-mesh'
    let connection

    async function rpc(method, payload = {}) {
      if (!connection) throw new Error('宿主连接服务不可用')
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 60000)
      try {
        const result = await connection.rpc.call('/api', ENDPOINT, { method, payload }, controller.signal)
        if (!result?.ok) throw new Error(result?.error?.message || '请求失败')
        return result.value
      } catch (error) {
        if (error?.name === 'AbortError') throw new Error('请求超时，请稍后重试')
        throw error
      } finally {
        clearTimeout(timer)
      }
    }

    const clone = value => JSON.parse(JSON.stringify(value))
    const fmtTime = value => {
      if (!value) return '—'
      try { return new Date(value).toLocaleString() } catch { return value }
    }

    const css = `
      .bp-root{box-sizing:border-box;width:100%;max-width:1040px;margin:0 auto;padding:18px 16px 40px;color:var(--dsw-alias-label-primary);font:14px/1.6 inherit;}
      .bp-main-scroll{box-sizing:border-box;flex:1 1 auto;width:100%;height:100%;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent;}
      .bp-main-scroll::-webkit-scrollbar{width:10px;height:10px;}
      .bp-main-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border:3px solid transparent;border-radius:999px;background-clip:content-box;}
      .bp-main-scroll::-webkit-scrollbar-track{background:transparent;}
      .bp-root.bp-main-page{padding-top:calc(var(--dsh-frame-top-clearance,0px) + 22px);padding-bottom:56px;}
      .bp-root *{box-sizing:border-box;}
      .bp-head{display:flex;gap:12px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;margin-bottom:14px;}
      .bp-title{font-size:22px;font-weight:650;margin:0 0 4px;letter-spacing:-.02em;}
      .bp-sub{color:var(--dsw-alias-label-secondary);margin:0;}
      .bp-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;}
      .bp-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px;}
      .bp-card h3{font-size:15px;margin:0 0 10px;}
      /* 设置页经常以窄面板打开，不按视口宽度猜容器宽度：一律单列，字段组按可用宽度自动换行。 */
      .bp-layout{display:flex;flex-direction:column;gap:12px;align-items:stretch;}
      .bp-list{display:flex;flex-direction:row;flex-wrap:wrap;gap:6px;}
      .bp-pitem{flex:1 1 180px;min-width:150px;max-width:300px;text-align:left;background:transparent;border:1px solid transparent;border-radius:9px;padding:9px 10px;color:inherit;cursor:pointer;font:inherit;}
      .bp-pitem:hover{background:var(--dsw-alias-bg-layer-2);}
      .bp-pitem.on{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2);}
      .bp-pname{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .bp-pmeta{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:2px;}
      .bp-badge{display:inline-flex;align-items:center;border-radius:999px;padding:1px 8px;font-size:12px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap;}
      .bp-badge.ok{color:var(--dsw-alias-state-success-primary);border-color:currentColor;}
      .bp-badge.bad{color:var(--dsw-alias-state-error-primary);border-color:currentColor;}
      .bp-badge.warn{color:var(--dsw-alias-state-warn-primary);border-color:currentColor;}
      .bp-badge.info{color:var(--dsw-alias-brand-primary);border-color:currentColor;}
      .bp-tabs{display:flex;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l1);margin:16px 0;padding-bottom:8px;}
      .bp-tab{background:transparent;border:0;border-radius:8px;padding:7px 12px;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;}
      .bp-tab.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600;}
      .bp-btn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:inherit;border-radius:8px;padding:6px 11px;cursor:pointer;font:inherit;white-space:nowrap;}
      .bp-btn:hover{border-color:var(--dsw-alias-border-l2);}
      .bp-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font-weight:600;}
      .bp-btn.danger{color:var(--dsw-alias-state-error-primary);}
      .bp-btn:disabled{opacity:.45;cursor:not-allowed;}
      .bp-input,.bp-select,.bp-area{width:100%;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:7px 9px;font:inherit;outline:none;}
      .bp-input:focus,.bp-select:focus,.bp-area:focus{border-color:var(--dsw-alias-brand-primary);}
      .bp-area{min-height:74px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.5;}
      .bp-grid2,.bp-grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:12px;align-items:start;}
      .bp-field{display:flex;flex-direction:column;gap:5px;min-width:0;}
      .bp-field label{font-size:12px;color:var(--dsw-alias-label-secondary);}
      .bp-hint{font-size:12px;color:var(--dsw-alias-label-secondary);}
      .bp-section.bp-advanced{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:10px 12px;margin-top:0;background:var(--dsw-alias-bg-base);}
      .bp-advanced-summary{cursor:pointer;font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary);}
      .bp-advanced[open]>.bp-advanced-summary{margin-bottom:4px;}
      .bp-subdetails{border-top:1px solid var(--dsw-alias-border-l1);padding-top:12px;margin-top:12px;}
      .bp-subdetails>summary{cursor:pointer;font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary);}
      .bp-subdetails[open]>summary{margin-bottom:8px;}
      .bp-auth-box{border-top:1px dashed var(--dsw-alias-border-l1);padding-top:10px;display:grid;gap:10px;}
      .bp-auth-title{font-size:13px;font-weight:600;}
      .bp-section{border-top:1px solid var(--dsw-alias-border-l1);padding-top:15px;margin-top:15px;}
      .bp-section:first-child{border-top:0;padding-top:0;margin-top:0;}
      .bp-check{display:inline-flex;align-items:center;gap:7px;cursor:pointer;user-select:none;}
      .bp-banner{border-radius:9px;padding:9px 12px;margin-bottom:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);}
      .bp-banner.err{color:var(--dsw-alias-state-error-primary);border-color:currentColor;}
      .bp-banner.ok{color:var(--dsw-alias-state-success-primary);border-color:currentColor;}
      .bp-banner.warn{color:var(--dsw-alias-state-warn-primary);border-color:currentColor;}
      .bp-kv{display:grid;grid-template-columns:104px minmax(0,1fr);gap:4px 10px;font-size:13px;}
      .bp-kv dt{color:var(--dsw-alias-label-secondary);}
      .bp-kv dd{margin:0;word-break:break-all;}
      .bp-pre{white-space:pre-wrap;word-break:break-word;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px;font:12px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;max-height:360px;overflow:auto;margin:0;}
      .bp-table{width:100%;border-collapse:collapse;font-size:12px;}
      .bp-table th,.bp-table td{text-align:left;border-bottom:1px solid var(--dsw-alias-border-l1);padding:6px 8px;vertical-align:top;word-break:break-word;overflow-wrap:anywhere;}
      .bp-table th{color:var(--dsw-alias-label-secondary);font-weight:500;}
      .bp-timeline{list-style:none;margin:0;padding:0;}
      .bp-timeline li{display:flex;flex-wrap:wrap;gap:3px 10px;padding:6px 0;border-bottom:1px dashed var(--dsw-alias-border-l1);font-size:12px;}
      .bp-timeline li span:first-child{color:var(--dsw-alias-label-secondary);white-space:nowrap;}
      .bp-timeline li span:nth-child(2){font-weight:600;white-space:nowrap;}
      .bp-timeline li span:nth-child(3){flex:1 1 200px;min-width:0;word-break:break-word;}
      .bp-empty{color:var(--dsw-alias-label-secondary);padding:20px;text-align:center;}
      .bp-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;}
      .bp-mono{font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;}
      .bp-pitem:focus-visible,.bp-btn:focus-visible,.bp-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
      @media(max-width:520px){.bp-root{padding:14px 10px 32px}.bp-card{padding:12px}.bp-grid2,.bp-grid3{grid-template-columns:1fr}.bp-pitem{max-width:none}.bp-actions .bp-btn{flex:1 1 auto}}
      .bp-task-center{container-type:inline-size;}
      .bp-task-topline{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:10px;}
      .bp-task-topline h3{font-size:16px;margin:0 0 3px;}
      .bp-filter-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 10px;}
      .bp-filter-tab{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);padding:5px 10px;font:inherit;font-size:12px;cursor:pointer;}
      .bp-filter-tab:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);}
      .bp-filter-tab.on{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font-weight:600;}
      .bp-filter-tab.on .bp-filter-count{color:inherit;opacity:.82;}
      .bp-filter-count{font-size:11px;color:var(--dsw-alias-label-secondary);}
      .bp-task-controls{display:grid;grid-template-columns:minmax(150px,1fr) 152px auto;gap:8px;align-items:center;margin-bottom:12px;}
      .bp-task-workspace{display:grid;grid-template-columns:minmax(230px,310px) minmax(0,1fr);gap:12px;align-items:start;}
      .bp-task-list-pane{display:flex;flex-direction:column;gap:8px;min-width:0;}
      .bp-task-card{display:block;width:100%;text-align:left;cursor:pointer;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:11px 12px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;}
      .bp-task-card:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);}
      .bp-task-card.on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary);}
      .bp-task-card-top{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;}
      .bp-task-title{font-weight:650;font-size:14px;line-height:1.4;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);}
      .bp-task-id{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:3px;word-break:break-all;}
      .bp-task-summary{font-size:12px;color:var(--dsw-alias-label-secondary);margin:7px 0 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;}
      .bp-task-card-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:7px;}
      .bp-task-placeholder{padding:30px 18px;text-align:center;color:var(--dsw-alias-label-secondary);}
      .bp-task-detail{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px;min-width:0;}
      .bp-task-detail-head{display:flex;flex-direction:column;gap:7px;}
      .bp-task-detail-title{margin:0;font-size:20px;line-height:1.35;letter-spacing:-.01em;overflow-wrap:anywhere;}
      .bp-task-meta{display:flex;gap:5px 12px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:12px;}
      .bp-task-back{display:none;align-self:flex-start;}
      .bp-task-section{border-top:1px solid var(--dsw-alias-border-l1);margin-top:14px;padding-top:13px;}
      .bp-task-section h3{font-size:13px;margin:0 0 8px;}
      .bp-task-section p{font-size:13px;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;}
      .bp-task-result-block + .bp-task-result-block{margin-top:10px;}
      .bp-task-result-block h4{margin:0 0 4px;font-size:12px;color:var(--dsw-alias-label-secondary);font-weight:600;}
      .bp-task-file{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);}
      .bp-task-file + .bp-task-file{margin-top:6px;}
      .bp-task-file-main{min-width:0;flex:1 1 160px;overflow-wrap:anywhere;}
      .bp-task-file-name{font-size:13px;font-weight:600;}
      .bp-task-file-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px;}
      .bp-task-report{margin-top:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-base);}
      .bp-task-report summary{cursor:pointer;padding:8px 10px;font-size:12px;font-weight:600;}
      .bp-task-report .bp-pre{border:0;border-top:1px solid var(--dsw-alias-border-l1);border-radius:0;max-height:360px;}
      .bp-sr-only{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;}
      @container (max-width: 820px){
        .bp-task-workspace{grid-template-columns:1fr;}
        .bp-task-workspace .bp-task-detail-pane{display:none;}
        .bp-task-workspace.has-detail .bp-task-list-pane{display:none;}
        .bp-task-workspace.has-detail .bp-task-detail-pane{display:block;}
        .bp-task-back{display:inline-flex;}
        .bp-task-controls{grid-template-columns:minmax(0,1fr) 152px;}
      }
      @container (max-width: 520px){
        .bp-task-controls{grid-template-columns:1fr;}
        .bp-task-detail{padding:13px;}
        .bp-kv{grid-template-columns:88px minmax(0,1fr);}
      }
    `

    function Field({ label, hint, children }) {
      return h('div', { className: 'bp-field' },
        label ? h('label', null, label) : null,
        children,
        hint ? h('span', { className: 'bp-hint' }, hint) : null,
      )
    }

    function TextInput({ value, onChange, placeholder, type = 'text', disabled, autoComplete }) {
      return h('input', { className: 'bp-input', type, value: value ?? '', placeholder, disabled, autoComplete, onChange: e => onChange(e.target.value) })
    }

    function TextArea({ value, onChange, rows = 3, placeholder, disabled }) {
      return h('textarea', { className: 'bp-area', rows, value: value ?? '', placeholder, disabled, onChange: e => onChange(e.target.value) })
    }

    function Check({ checked, onChange, label, disabled }) {
      return h('label', { className: 'bp-check' }, h('input', { type: 'checkbox', checked: checked === true, disabled, onChange: e => onChange(e.target.checked) }), label)
    }

    function Badge({ children, tone }) {
      return h('span', { className: `bp-badge ${tone || ''}` }, children)
    }

    function asArrayUrls(status) {
      const urls = Array.isArray(status?.urls) ? status.urls.filter(Boolean) : []
      if (!urls.length && status?.localUrl) urls.push(status.localUrl)
      return urls.filter((item, index) => urls.indexOf(item) === index)
    }

    // 定稿品牌图标几何（与 icon.svg、任务中心 brand-mark 共享同一拓扑）。
    const DWM_ICON_NODES = [
      [15.46, 8.41, 2.45],
      [5.46, 16.79, 2.46],
      [22.93, 17.07, 2.47],
      [30.53, 19.01, 2.47],
      [15.69, 27.52, 2.53],
    ]
    const DWM_ICON_EDGES = [
      [0, 1], [0, 2], [1, 4], [2, 4], [2, 3], [4, 3],
    ]

    function DevWorkerMeshIcon({ size = 16 }) {
      const edge = Number(size) || 16
      return h('svg', {
        width: edge,
        height: edge,
        viewBox: '0 0 36 36',
        fill: 'none',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('g', { stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' },
          DWM_ICON_EDGES.map(([a, b]) => h('line', {
            key: `dwm-edge-${a}-${b}`,
            x1: DWM_ICON_NODES[a][0], y1: DWM_ICON_NODES[a][1],
            x2: DWM_ICON_NODES[b][0], y2: DWM_ICON_NODES[b][1],
          })),
        ),
        h('g', { fill: 'currentColor' },
          DWM_ICON_NODES.map(([cx, cy, r], index) => h('circle', { key: `dwm-node-${index}`, cx, cy, r })),
        ),
      )
    }

    const TASK_STATUS_OPTIONS = [
      ['all', '全部状态'], ['active', '进行中'], ['succeeded', '已完成'], ['failed', '失败'], ['cancelled', '已取消'],
    ]
    const TASK_FILE_ROLE_LABELS = { input: '输入文件', output: '输出文件', file: '文件' }
    const TASK_MODE_LABELS = { local: '本机执行', network: '已转发给已关联节点执行', remote: '本机代远端节点执行' }

    function taskTypeBadge(task) {
      return h(Badge, { tone: 'ok' }, task.typeLabel || task.type || '任务')
    }
    function taskStatusBadge(task) {
      const tone = ['ok', 'bad', 'warn', 'info'].includes(task.statusTone) ? task.statusTone : ''
      return h(Badge, { tone }, task.statusLabel || task.status || '未知状态')
    }
    function taskErrorText(error) {
      const code = error?.code || ''
      const message = error?.message || ''
      return code && message ? code + '：' + message : (message || code || '执行失败')
    }
    function taskFileHref(taskId, key) {
      return '/api/' + ENDPOINT + '/file?taskId=' + encodeURIComponent(taskId) + '&key=' + encodeURIComponent(key)
    }
    function TaskSection({ title, children }) {
      return h('div', { className: 'bp-task-section' }, h('h3', null, title), children)
    }

    function TaskFileList({ task }) {
      const files = Array.isArray(task.files) ? task.files : []
      if (!files.length) return h('p', { className: 'bp-hint' }, '暂无任务文件。')
      return h('div', null, files.map(file => h('div', { key: file.key, className: 'bp-task-file' },
        h('div', { className: 'bp-task-file-main' },
          h('div', { className: 'bp-task-file-name' }, file.name || '文件'),
          h('div', { className: 'bp-task-file-meta' }, [
            TASK_FILE_ROLE_LABELS[file.role || file.kind] || file.role || file.kind || '文件',
            Number.isFinite(Number(file.size)) ? Number(file.size) + ' 字节' : '',
            file.sha256 ? 'SHA-256 ' + String(file.sha256).slice(0, 12) : '',
          ].filter(Boolean).join(' · ')),
        ),
        h('a', { className: 'bp-btn', href: taskFileHref(task.id, file.key), download: file.name || 'file' }, '下载'),
      )))
    }

    function TaskDetail({ task, onBack, refreshError }) {
      const result = task.result || {}
      const info = [
        ['任务类型', task.typeLabel || task.type],
        ['入口来源', task.sourceLabel || '—'],
        task.origin === 'remote' ? ['来源节点', task.sourceNodeId || '—'] : null,
        ['执行位置', task.executionLabel || TASK_MODE_LABELS[task.mode] || task.mode || '—'],
      ].filter(Boolean)
      return h('div', null,
        refreshError ? h('div', { className: 'bp-banner err', style: { marginBottom: '10px' } }, '刷新任务失败：' + refreshError) : null,
        h('div', { className: 'bp-task-detail' },
          h('div', { className: 'bp-task-detail-head' },
            h('button', { type: 'button', className: 'bp-btn bp-task-back', onClick: onBack }, '← 返回任务列表'),
            h('div', { className: 'bp-row' }, taskTypeBadge(task), task.origin === 'remote' ? h(Badge, { tone: 'info' }, task.originLabel || '接收的远端任务') : null, taskStatusBadge(task)),
            h('h2', { className: 'bp-task-detail-title' }, task.title || task.id),
            h('div', { className: 'bp-mono bp-hint' }, task.id),
            (task.subtitle || task.sourceLabel) ? h('div', { className: 'bp-hint' }, [task.subtitle, task.sourceLabel].filter(Boolean).join(' · ')) : null,
            h('div', { className: 'bp-task-meta' },
              h('span', null, '创建 ' + fmtTime(task.createdAt)),
              h('span', null, '更新 ' + fmtTime(task.updatedAt)),
              task.finishedAt ? h('span', null, '结束 ' + fmtTime(task.finishedAt)) : null,
            ),
          ),
          task.error ? h('div', { className: 'bp-banner err', style: { marginTop: '12px' } }, taskErrorText(task.error)) : null,
          result.summary ? h(TaskSection, { title: '任务结果' }, h('p', null, result.summary)) : null,
          task.description ? h(TaskSection, { title: '任务说明' }, h('p', null, task.description)) : null,
          h(TaskSection, { title: '任务信息' },
            h('dl', { className: 'bp-kv' }, info.flatMap(([label, value], i) => [
              h('dt', { key: 'dt-' + i }, label),
              h('dd', { key: 'dd-' + i }, value === undefined || value === null || value === '' ? '—' : value),
            ]))
          ),
          h(TaskSection, { title: '任务文件' }, h(TaskFileList, { task })),
        ),
      )
    }

    function TaskCenterPanel({ setError, notify }) {
      const [query, setQuery] = useState('')
      const [appliedQuery, setAppliedQuery] = useState('')
      const [status, setStatus] = useState('all')
      const [newTitle, setNewTitle] = useState('')
      const [newDescription, setNewDescription] = useState('')
      const [submitting, setSubmitting] = useState(false)
      const [tasks, setTasks] = useState([])
      const [counts, setCounts] = useState(null)
      const [total, setTotal] = useState(0)
      const [loaded, setLoaded] = useState(false)
      const [listError, setListError] = useState('')
      const [selectedId, setSelectedId] = useState('')
      const [selected, setSelected] = useState(null)
      const [detailLoading, setDetailLoading] = useState(false)
      const [detailError, setDetailError] = useState('')
      const [refreshing, setRefreshing] = useState(false)
      const [reloadTick, setReloadTick] = useState(0)
      const listRequest = useRef(0)
      const detailRequest = useRef(0)
      const previousFilter = useRef('')

      useEffect(() => {
        const timer = setTimeout(() => setAppliedQuery(query.trim()), 220)
        return () => clearTimeout(timer)
      }, [query])

      const filterKey = appliedQuery + '|' + status
      useEffect(() => {
        if (previousFilter.current && previousFilter.current !== filterKey) {
          setSelectedId('')
          setSelected(null)
          setDetailError('')
        }
        previousFilter.current = filterKey
      }, [filterKey])

      const loadList = async () => {
        const seq = ++listRequest.current
        try {
          const result = await rpc('tasks.list', { q: appliedQuery, status })
          if (seq !== listRequest.current) return
          setTasks(Array.isArray(result?.tasks) ? result.tasks : [])
          setCounts(result?.counts || null)
          setTotal(Number(result?.total) || 0)
          setLoaded(true)
          setListError('')
        } catch (error) {
          if (seq !== listRequest.current) return
          setLoaded(true)
          setListError(error.message)
        }
      }
      const loadDetail = async (quiet = false) => {
        if (!selectedId) {
          setSelected(null)
          setDetailError('')
          setDetailLoading(false)
          return
        }
        const seq = ++detailRequest.current
        if (!quiet) setDetailLoading(true)
        try {
          const result = await rpc('tasks.get', { id: selectedId })
          if (seq !== detailRequest.current) return
          setSelected(result?.task || null)
          setDetailError('')
        } catch (error) {
          if (seq !== detailRequest.current) return
          setDetailError(error.message)
          if (!quiet) setSelected(null)
        } finally {
          if (seq === detailRequest.current && !quiet) setDetailLoading(false)
        }
      }

      useEffect(() => {
        loadList()
        const timer = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) loadList() }, 3000)
        return () => clearInterval(timer)
      }, [appliedQuery, status, reloadTick])

      useEffect(() => {
        if (!selectedId) {
          setSelected(null)
          setDetailError('')
          setDetailLoading(false)
          return
        }
        loadDetail()
        const timer = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) loadDetail(true) }, 3000)
        return () => clearInterval(timer)
      }, [selectedId, reloadTick])

      const refreshNow = async () => {
        if (refreshing) return
        setRefreshing(true)
        setError('')
        try {
          await loadList()
          if (selectedId) await loadDetail(true)
        } finally { setRefreshing(false) }
      }

      const clearSelected = () => {
        setSelectedId('')
        setSelected(null)
        setDetailError('')
      }
      const submitTask = async () => {
        if (submitting || !newTitle.trim() || !newDescription.trim()) return
        setError(''); setSubmitting(true)
        try {
          const created = await rpc('node.task.submit', { title: newTitle.trim(), description: newDescription.trim() })
          setNewTitle(''); setNewDescription('')
          setQuery(''); setAppliedQuery(''); setStatus('all')
          setSelectedId(created.taskId); setSelected(null); setDetailLoading(true); setDetailError('')
          setReloadTick(current => current + 1)
          notify?.('任务已提交：' + created.taskId + '。节点会先在本机执行，本机做不了时自动转发给已关联节点。')
        } catch (error) { setError(error.message) } finally { setSubmitting(false) }
      }
      const filtered = Boolean(query.trim() || status !== 'all')
      const totalAll = counts?.total ?? total
      const resultLabel = filtered ? '筛选出 ' + total + ' 项 / 全部 ' + totalAll + ' 项' : '共 ' + total + ' 项'
      return h('div', { className: 'bp-task-center' },
        h('div', { className: 'bp-task-topline' },
          h('div', null,
            h('h3', null, '任务中心'),
            h('p', { className: 'bp-hint', style: { margin: 0 } }, '本机任务和接收的远端任务都在这里。提交任务只需名称和描述。'),
          ),
          h('button', { type: 'button', className: 'bp-btn', disabled: refreshing, onClick: refreshNow }, refreshing ? '刷新中…' : '刷新'),
        ),
        h('div', { className: 'bp-card' },
          h('h3', null, '提交任务'),
          h('p', { className: 'bp-hint', style: { marginTop: 0 } }, '只需填写任务名称和描述。节点会先在本机执行；本机做不了时自动转发给已关联节点，能做的节点执行后回传结果。'),
          h('div', { className: 'bp-grid2' },
            h(Field, { label: '任务名称' }, h(TextInput, { value: newTitle, onChange: setNewTitle, placeholder: '例如：检查风控前端 bug 或 打包 Linux 版客户端' })),
          ),
          h(Field, { label: '任务描述' }, h(TextArea, { value: newDescription, rows: 3, placeholder: '描述要做什么、交付什么；已配置的 Git 仓库地址会自动提供给执行节点。', onChange: setNewDescription })),
          h('div', { className: 'bp-actions' }, h('button', { type: 'button', className: 'bp-btn primary', disabled: submitting || !newTitle.trim() || !newDescription.trim(), onClick: submitTask }, submitting ? '正在提交…' : '提交任务')),
        ),
        h('div', { className: 'bp-task-controls' },
          h('div', null,
            h('label', { className: 'bp-sr-only', htmlFor: 'bp-task-search' }, '搜索任务'),
            h('input', { id: 'bp-task-search', className: 'bp-input', type: 'search', placeholder: '搜索任务号、标题或描述', value: query, onChange: e => setQuery(e.target.value) }),
          ),
          h('div', null,
            h('label', { className: 'bp-sr-only', htmlFor: 'bp-task-status-filter' }, '按状态筛选'),
            h('select', { id: 'bp-task-status-filter', className: 'bp-select', value: status, onChange: e => setStatus(e.target.value) }, TASK_STATUS_OPTIONS.map(([value, label]) => h('option', { key: value, value }, label))),
          ),
          h('span', { className: 'bp-hint' }, resultLabel),
        ),
        listError ? h('div', { className: 'bp-banner err' }, tasks.length ? '刷新任务列表失败：' + listError + '。当前显示上次读取的结果。' : '读取任务列表失败：' + listError) : null,
        h('div', { className: 'bp-task-workspace' + (selectedId ? ' has-detail' : '') },
          h('div', { className: 'bp-task-list-pane' },
            !loaded
              ? h('div', { className: 'bp-card bp-empty' }, '正在读取任务…')
              : tasks.length === 0
                ? h('div', { className: 'bp-card bp-empty' }, filtered ? '没有匹配的任务，调整搜索词或筛选条件后再试。' : '还没有节点任务。填写上面的任务信息即可提交，不需要选择工作流或执行方式。')
                : tasks.map(task => h('button', {
                  key: task.id, type: 'button', className: 'bp-task-card' + (task.id === selectedId ? ' on' : ''),
                  'aria-pressed': task.id === selectedId,
                  onClick: () => { setSelectedId(task.id); setSelected(null); setDetailLoading(true); setDetailError('') },
                },
                  h('div', { className: 'bp-task-card-top' }, taskTypeBadge(task), task.origin === 'remote' ? h(Badge, { tone: 'info' }, task.originLabel || '接收的远端任务') : null, taskStatusBadge(task)),
                  h('div', { className: 'bp-task-title' }, task.title || task.id),
                  h('div', { className: 'bp-mono bp-task-id' }, task.id),
                  task.summary ? h('div', { className: 'bp-task-summary' }, task.summary) : null,
                  h('div', { className: 'bp-task-card-meta' }, [task.sourceLabel, fmtTime(task.updatedAt), task.fileCount ? '文件 ' + task.fileCount : ''].filter(Boolean).join(' · ')),
                )),
          ),
          h('div', { className: 'bp-task-detail-pane' },
            !selectedId
              ? h('div', { className: 'bp-card bp-task-placeholder' }, h('h3', { style: { margin: '0 0 6px' } }, '选择一个任务查看详情'), h('p', { className: 'bp-hint', style: { margin: 0 } }, '选择后可查看摘要、执行信息、任务文件与下载入口。'))
              : selected
                ? h(TaskDetail, { task: selected, onBack: clearSelected, refreshError: detailError })
                : detailLoading
                  ? h('div', { className: 'bp-card bp-empty' }, '正在读取任务详情…')
                  : h('div', { className: 'bp-task-detail' },
                      h('button', { type: 'button', className: 'bp-btn', onClick: clearSelected }, '← 返回任务列表'),
                      h('div', { className: 'bp-banner err', style: { marginTop: '12px' } }, detailError || '任务不存在或已被清理。'),
                    ),
          ),
        ),
      )
    }

    const WRITE_VERIFICATION_ACTIONS = {
      git: ['edit_workspace', 'commit_local'],
      svn: ['edit_workspace', 'commit_local'],
      local: ['edit_workspace'],
      zentao: [],
    }
    const VERIFIABLE_ACTIONS_FALLBACK = ['edit_workspace', 'commit_local']
    const resourceNeedsWriteConfirm = resource => {
      const allowed = WRITE_VERIFICATION_ACTIONS[resource?.kind] || VERIFIABLE_ACTIONS_FALLBACK
      return (resource?.ceiling || []).some(item => allowed.includes(item?.action))
    }
    const resourcesNeedWriteConfirm = resources => (resources || []).some(resource => resourceNeedsWriteConfirm(resource))
    const WRITE_CONFIRM_WARNING = '本次自检包含可真实验证的写入能力。自检会真实执行这些已声明的写入能力：在隔离工作区中修改文件、执行本地提交或 SVN 提交；' +
      '这可能产生不可回滚的提交与变更，SVN 提交会进入仓库历史，即使删除内容历史记录仍会保留。' +
      '自检完成后会尽力回滚/清理；无法回滚时会报告发生了什么和残留位置，需要手动处理。确定继续吗？'
    const confirmWriteActions = () => {
      if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
      return window.confirm(WRITE_CONFIRM_WARNING)
    }

    function ResourceVerification({ verification, actions }) {
      if (!verification) return null
      const rollback = verification.rollback
      const rollbackTone = rollback ? (rollback.status === 'failed' ? 'bad' : rollback.status === 'residue' ? 'warn' : 'ok') : ''
      const rollbackLabel = { clean: '已回滚/清理', residue: '回滚后有残留', failed: '回滚/清理失败' }
      return h('div', { style: { marginTop: '8px' } },
        (verification.actions || []).length ? h('div', null,
          h('div', { className: 'bp-hint' }, '写入能力真实验证：'),
          verification.actions.map((item, index) => h('div', { key: index, className: 'bp-banner ' + (item.ok ? 'ok' : 'err'), style: { margin: '4px 0 0', padding: '6px 10px' } },
            h('strong', null, actions?.[item.action]?.label || item.action),
            item.ok ? ' · 已验证' : ' · 未通过',
            item.message ? '：' + item.message : '',
          )),
        ) : null,
        rollback ? h('div', { className: 'bp-banner ' + (rollback.status === 'failed' ? 'err' : rollback.status === 'residue' ? 'warn' : 'ok'), style: { margin: '8px 0 0', padding: '6px 10px' } },
          h(Badge, { tone: rollbackTone }, rollbackLabel[rollback.status] || rollback.status),
          rollback.summary ? h('span', { style: { marginLeft: '8px' } }, rollback.summary) : null,
          (rollback.items || []).map((item, index) => h('div', { key: index, style: { marginTop: '4px' } },
            (item.action ? (actions?.[item.action]?.label || item.action) + ' · ' : '') + (item.message || ''),
            item.location ? h('div', { className: 'bp-hint', style: { wordBreak: 'break-all' } }, '位置：' + item.location) : null,
            item.manualActionRequired === true ? h('strong', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, '需要手动处理') : null,
          )),
        ) : null,
      )
    }

    function NodeConfigurationPanel({ notify, setError }) {
      const [view, setView] = useState(null)
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [secrets, setSecrets] = useState({})
      const [token, setToken] = useState('')
      const [peers, setPeers] = useState([])
      const [peerDraft, setPeerDraft] = useState({ baseUrl: '', linkToken: '' })
      const [peerBusy, setPeerBusy] = useState(false)
      const [linkToken, setLinkToken] = useState('')
      const load = useCallback(async () => {
        try {
          const [next, peerResult] = await Promise.all([rpc('nodeConfiguration.get'), rpc('nodePeers.list')])
          setView(next); setDraft(clone(next.desired))
          setPeers(Array.isArray(peerResult?.peers) ? peerResult.peers : [])
        } catch (error) { setError(error.message) }
      }, [])
      useEffect(() => { load() }, [])
      const change = mutate => setDraft(current => { const next = clone(current); mutate(next); return next })
      const act = async (fn, message) => {
        if (busy) return
        setError(''); setBusy(true)
        try { await fn(); if (message) notify(message); await load() }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      if (!view || !draft) return h('div', { className: 'bp-card bp-empty' }, '正在读取节点配置…')
      const dirty = JSON.stringify(draft) !== JSON.stringify(view.desired)
      const status = view.status || {}
      const statusTone = status.state === 'ready' ? 'ok' : status.state === 'degraded' ? 'warn' : 'bad'
      const models = Array.isArray(view.modelCatalog?.models) ? view.modelCatalog.models : []
      const providers = [...new Set(models.map(item => item.provider))]
      const fixedModels = models.filter(item => item.provider === draft.model.provider)
      const saveDraft = async () => {
        const result = await rpc('nodeConfiguration.save', { config: draft, expectedRevision: draft.revision })
        setView(result); setDraft(clone(result.desired)); return result
      }
      const saveAndCheck = async () => {
        const needsWriteConfirm = resourcesNeedWriteConfirm(draft.resources)
        if (needsWriteConfirm && !confirmWriteActions()) return
        setError(''); setBusy(true)
        try {
          await saveDraft()
          const check = await rpc('nodeConfiguration.check', needsWriteConfirm ? { confirmWriteActions: true } : {})
          const current = await rpc('nodeConfiguration.get')
          setView(current); setDraft(clone(current.desired))
          notify(check.canStart ? (check.ok ? '当前配置自检通过，可以应用。' : '配置可以应用，但指定模型等部分不可用，请查看自检结果。') : '自检未通过，节点不能应用并接收任务。')
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const apply = async () => {
        setError(''); setBusy(true)
        try {
          const result = await rpc('nodeConfiguration.apply', { expectedRevision: draft.revision })
          setView(result); setDraft(clone(result.desired)); notify('节点配置已生效。')
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const toggleGrant = (resource, action, enabled) => change(next => {
        const target = next.resources.find(item => item.id === resource.id)
        if (!target) return
        target.ceiling = enabled
          ? [...target.ceiling.filter(item => item.action !== action), { action, scope: {} }]
          : target.ceiling.filter(item => item.action !== action)
      })
      const checkForResource = id => {
        const applied = (view.applied?.resources || []).find(item => item.id === id)
        const needsWriteConfirm = resourceNeedsWriteConfirm(applied)
        if (needsWriteConfirm && !confirmWriteActions()) return
        act(async () => {
          await rpc('nodeConfiguration.resource.check', needsWriteConfirm ? { resourceId: id, confirmWriteActions: true } : { resourceId: id })
          notify('资源检查已更新。')
        })
      }
      const saveSecret = (resource, value) => act(async () => {
        await rpc('nodeConfiguration.resourceSecret.set', { resourceId: resource.id, value })
        setSecrets(current => ({ ...current, [resource.id]: '' }))
        notify('登录凭据已交给 DSH 保存，界面不回显。')
      })
      const removeSecret = resource => act(async () => { await rpc('nodeConfiguration.resourceSecret.remove', { resourceId: resource.id }); notify('已移除该资源的登录凭据。') })
      const rotate = async () => {
        if (busy) return
        setError(''); setBusy(true)
        try { const result = await rpc('nodeConfiguration.rotateToken'); setToken(result.token); notify('访问口令已轮换；这里只显示这一次。') }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const copyToClipboard = async (text, message) => {
        if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('当前环境不支持剪贴板，请手动选择内容。')
        await navigator.clipboard.writeText(text)
        if (message) notify(message)
      }
      const revealLink = async () => {
        if (busy) return
        if (linkToken) { setLinkToken(''); return }
        setError(''); setBusy(true)
        try { const result = await rpc('nodeLink.reveal'); setLinkToken(result.token || '') }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const rotateLink = async () => {
        if (busy) return
        setError(''); setLinkToken(''); setBusy(true)
        try { const result = await rpc('nodeLink.rotate'); setLinkToken(result.token); notify('节点互联口令已轮换；已关联节点的独立凭据和网页访问口令不受影响。') }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const copyConnection = async () => {
        setError('')
        if (!linkUrls.length) { setError('节点监听未运行，没有可用的访问地址。'); return }
        try {
          const result = linkToken ? { token: linkToken } : await rpc('nodeLink.reveal')
          if (!result?.token) throw new Error('尚未生成节点互联口令。')
          setLinkToken(result.token)
          await copyToClipboard(linkUrls[0] + '\n互联口令：' + result.token, '节点接入信息已复制。')
        } catch (error) { setError(error.message) }
      }
      const addPeer = async () => {
        if (peerBusy) return
        setError('')
        if (!peerDraft.baseUrl.trim() || !peerDraft.linkToken.trim()) { setError('请输入对方节点地址和互联口令。'); return }
        setPeerBusy(true)
        try {
          await rpc('nodePeers.add', { baseUrl: peerDraft.baseUrl.trim(), linkToken: peerDraft.linkToken.trim() })
          setPeerDraft({ baseUrl: '', linkToken: '' }); notify('节点关联已建立。'); await load()
        } catch (error) { setError(error.message) } finally { setPeerBusy(false) }
      }
      const testPeer = async peer => {
        if (peerBusy) return
        setError(''); setPeerBusy(true)
        try {
          const result = await rpc('nodePeers.test', { nodeId: peer.nodeId })
          await load()
          if (result.peer?.online) notify('节点连接正常。')
          else setError('节点连接失败：' + (result.peer?.lastError || '无法访问'))
        } catch (error) { setError(error.message) } finally { setPeerBusy(false) }
      }
      const removePeer = async peer => {
        if (peerBusy) return
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm('移除节点 ' + peer.nodeId + ' 的关联？本机保存的关联凭据会被清除。')) return
        setError(''); setPeerBusy(true)
        try { await rpc('nodePeers.remove', { nodeId: peer.nodeId }); await load(); notify('节点关联已移除。') }
        catch (error) { setError(error.message) } finally { setPeerBusy(false) }
      }
      const linkUrls = [...new Set([...(view?.listener?.urls || []), view?.listener?.localUrl].filter(Boolean))]
      return h('div', { className: 'bp-layout' },
        token ? h('div', { className: 'bp-banner ok' }, h('strong', null, '新的访问口令（只显示这一次）：'), h('div', { className: 'bp-mono', style: { wordBreak: 'break-all', marginTop: '6px' } }, token)) : null,
        h('div', { className: 'bp-card' },
          h('div', { className: 'bp-row', style: { justifyContent: 'space-between' } },
            h('div', null, h('h3', { style: { margin: 0 } }, '节点信息与当前状态'), h('div', { className: 'bp-hint' }, status.message || '') ),
            h(Badge, { tone: statusTone }, status.state === 'ready' ? '自检通过' : status.state === 'degraded' ? '受限可用' : '不可接任务'),
          ),
          h('div', { className: 'bp-kv', style: { marginTop: '10px' } },
            h('dt', null, '节点 ID'), h('dd', { className: 'bp-mono' }, view.nodeId || '—'),
            h('dt', null, '机器名'), h('dd', null, view.observed?.hostname || '—'),
            h('dt', null, '系统'), h('dd', null, (view.observed?.platform || '—') + ' ' + (view.observed?.release || '')),
            h('dt', null, '本机地址'), h('dd', null, (view.observed?.addresses || []).join('、') || '无局域网地址'),
            h('dt', null, '生效版本'), h('dd', null, '修订 ' + (view.applied?.revision ?? 0) + (view.appliedAt ? ' · ' + fmtTime(view.appliedAt) : '')),
            h('dt', null, '监听服务'), h('dd', null, view.listener ? (view.listener.running ? '正在监听 ' + view.applied.host + ':' + view.applied.port : (view.listener.error || '监听未启动')) : '由 DSH 启动时检查'),
          ),
          h('p', { className: 'bp-hint' }, dirty ? '界面中有尚未保存的修改。' : (view.applied?.revision === view.desired.revision ? '当前没有待应用的修改。' : '已保存的配置尚未应用，运行中的仍是生效版本。')),
        ),
        h('div', { className: 'bp-card' },
          h('h3', null, '节点互联'),
          h('p', { className: 'bp-hint' }, '这里显示其他节点访问本节点所用的地址和互联口令；网页登录访问口令与它独立。'),
          h('div', { className: 'bp-field' },
            h('label', null, '可访问地址'),
            linkUrls.length
              ? linkUrls.map(url => h('div', { key: url, className: 'bp-row', style: { marginTop: '4px' } },
                  h('span', { className: 'bp-mono', style: { flex: '1 1 220px', wordBreak: 'break-all' } }, url),
                  h('button', { type: 'button', className: 'bp-btn', onClick: () => copyToClipboard(url, '节点地址已复制。').catch(error => setError(error.message)) }, '复制地址'),
                ))
              : h('span', { className: 'bp-hint' }, '监听未运行；应用监听配置并启动后这里会显示可访问地址。'),
          ),
          h('div', { className: 'bp-row', style: { marginTop: '10px' } },
            h('span', { className: 'bp-hint' }, '互联口令'),
            h(Badge, { tone: view.linkTokenConfigured ? 'ok' : 'bad' }, view.linkTokenConfigured ? '已生成' : '未生成'),
            h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: revealLink }, linkToken ? '隐藏互联口令' : '显示互联口令'),
            h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: rotateLink }, '轮换互联口令'),
            h('button', { type: 'button', className: 'bp-btn', disabled: !linkUrls.length, onClick: copyConnection }, '复制接入信息'),
          ),
          linkToken
            ? h('div', { className: 'bp-banner ok', style: { marginTop: '8px' } }, h('div', { className: 'bp-hint' }, '节点互联口令：'), h('div', { className: 'bp-mono', style: { wordBreak: 'break-all', marginTop: '4px' } }, linkToken))
            : h('p', { className: 'bp-hint' }, '互联口令默认不显示；只有点击“显示互联口令”或“复制接入信息”时才读取。'),
          h('div', { className: 'bp-section' },
            h('h3', null, '已关联节点'),
            h('p', { className: 'bp-hint' }, '关联后双方保存独立凭据，重启后自动重连；任务邀请会发给这里的节点。'),
            peers.length === 0
              ? h('p', { className: 'bp-hint' }, '还没有关联节点。')
              : peers.map(peer => h('div', { key: peer.nodeId, className: 'bp-subdetails', open: true },
                  h('div', { className: 'bp-row', style: { justifyContent: 'space-between' } },
                    h('strong', { className: 'bp-mono', style: { wordBreak: 'break-all' } }, peer.nodeId),
                    h(Badge, { tone: peer.online ? 'ok' : 'warn' }, peer.online ? '在线' : '离线'),
                  ),
                  h('div', { className: 'bp-hint', style: { wordBreak: 'break-all' } }, peer.baseUrl || '缺少访问地址'),
                  h('div', { className: 'bp-hint' }, (peer.source === 'manual' ? '手工关联' : '任务关联') + ' · 最近连接 ' + fmtTime(peer.lastConnectedAt) + ' · 最近尝试 ' + fmtTime(peer.lastAttemptAt)),
                  peer.lastError ? h('div', { className: 'bp-hint' }, '最近失败：' + peer.lastError) : null,
                  peer.credentialConfigured === false ? h('div', { className: 'bp-hint' }, '缺少本地关联凭据，请重新添加。') : null,
                  h('div', { className: 'bp-row', style: { marginTop: '7px' } },
                    h('button', { type: 'button', className: 'bp-btn', disabled: peerBusy, onClick: () => testPeer(peer) }, '测试连接'),
                    h('button', { type: 'button', className: 'bp-btn danger', disabled: peerBusy, onClick: () => removePeer(peer) }, '移除'),
                  ),
                )),
          ),
          h('div', { className: 'bp-section' },
            h('h3', null, '添加关联节点'),
            h('div', { className: 'bp-grid2' },
              h(Field, { label: '对方节点地址', hint: '例如 http://192.168.1.20:8657' }, h(TextInput, { value: peerDraft.baseUrl, placeholder: 'http://host:port', onChange: value => setPeerDraft(current => ({ ...current, baseUrl: value })) })),
              h(Field, { label: '对方互联口令' }, h(TextInput, { type: 'password', value: peerDraft.linkToken, autoComplete: 'off', placeholder: '在对方节点配置页获取', onChange: value => setPeerDraft(current => ({ ...current, linkToken: value })) })),
            ),
            h('div', { className: 'bp-row', style: { marginTop: '10px' } },
              h('button', { type: 'button', className: 'bp-btn primary', disabled: peerBusy || !peerDraft.baseUrl.trim() || !peerDraft.linkToken.trim(), onClick: addPeer }, peerBusy ? '正在连接…' : '发起关联'),
              h('span', { className: 'bp-hint' }, '只需一方发起；成功后双方交换独立凭据，后续任务使用临时口令。'),
            ),
          ),
        ),
        h('div', { className: 'bp-card' },
          h('h3', null, '基本信息和监听访问'),
          h('div', { className: 'bp-grid2' },
            h(Field, { label: '节点名称' }, h(TextInput, { value: draft.name, onChange: value => change(next => { next.name = value }) })),
            h(Field, { label: '说明' }, h(TextInput, { value: draft.description, onChange: value => change(next => { next.description = value }) })),
            h(Field, { label: '监听地址', hint: '默认只监听本机。开启网络访问时明确选择可被访问的地址。' }, h(TextInput, { value: draft.host, onChange: value => change(next => { next.host = value }) })),
            h(Field, { label: '端口', hint: '默认 8657；冲突不会自动改端口。' }, h(TextInput, { type: 'number', value: draft.port, onChange: value => change(next => { next.port = Number(value) }) })),
          ),
          h('div', { style: { marginTop: '10px' } }, h(Check, { checked: draft.remoteAccess === true, label: '允许非本机访问（需要访问口令）', onChange: value => change(next => { next.remoteAccess = value; if (value && ['127.0.0.1', '::1'].includes(next.host)) next.host = '0.0.0.0'; if (!value) next.host = '127.0.0.1' }) })),
          h('p', { className: 'bp-hint' }, '从本机直接访问回环地址无需口令；经过反向代理的请求不会按本机免口令处理。'),
          h('div', { className: 'bp-row', style: { marginTop: '10px' } },
            h(Badge, { tone: view.tokenConfigured ? 'ok' : 'bad' }, view.tokenConfigured ? '访问口令已生成' : '缺少访问口令'),
            h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: rotate }, '轮换访问口令'),
            h('span', { className: 'bp-hint' }, '口令只保存在 DSH 凭据中，状态接口不回显值。'),
          ),
        ),
        h('div', { className: 'bp-card' },
          h('h3', null, '工作模型'),
          h('div', { className: 'bp-grid2' },
            h(Field, { label: '模型来源' }, h('select', { className: 'bp-select', value: draft.model.mode, onChange: e => change(next => { next.model.mode = e.target.value }) },
              h('option', { value: 'inherit' }, '继承 DSH 当前默认模型'), h('option', { value: 'fixed' }, '手动指定可用模型'),
            )),
            draft.model.mode === 'fixed' ? h(Field, { label: 'Provider' }, h('select', { className: 'bp-select', value: draft.model.provider, onChange: e => change(next => { next.model.provider = e.target.value; next.model.model = '' }) },
              h('option', { value: '' }, '选择 provider'), providers.map(provider => h('option', { key: provider, value: provider }, provider)),
            )) : h('div', null),
            draft.model.mode === 'fixed' ? h(Field, { label: '模型' }, h('select', { className: 'bp-select', value: draft.model.model, onChange: e => change(next => { next.model.model = e.target.value }) },
              h('option', { value: '' }, '选择模型'), fixedModels.map(model => h('option', { key: model.id, value: model.id }, model.name + ' · ' + model.id)),
            )) : h('div', null),
            h(Field, { label: '推理强度', hint: '可留空，由模型默认值决定。' }, h(TextInput, { value: draft.model.reasoningEffort || '', onChange: value => change(next => { next.model.reasoningEffort = value }) })),
          ),
          h('p', { className: 'bp-hint' }, view.modelCatalog?.defaultSelection ? 'DSH 默认：' + view.modelCatalog.defaultSelection.provider + ' / ' + view.modelCatalog.defaultSelection.model : 'DSH 没有可继承的默认模型。'),
          h('p', { className: 'bp-hint' }, '自检会实际调用模型。手动模型失败时只探测默认模型用于诊断，不会悄悄改变执行绑定。'),
        ),
        h('div', { className: 'bp-card' },
          h('h3', null, '工作区'),
          h('div', { className: 'bp-grid2' },
            h(Field, { label: '工作区根目录', hint: '任务在隔离工作区中读写，不直接修改资源来源。' }, h(TextInput, { value: draft.workspace.rootDir, onChange: value => change(next => { next.workspace.rootDir = value }) })),
            h(Field, { label: '保留天数' }, h(TextInput, { type: 'number', value: draft.workspace.retentionDays, onChange: value => change(next => { next.workspace.retentionDays = Number(value) }) })),
          ),
        ),
        h('div', { className: 'bp-card' },
          h('div', { className: 'bp-row', style: { justifyContent: 'space-between' } }, h('h3', { style: { margin: 0 } }, '资源与授权上限'), h('button', { type: 'button', className: 'bp-btn', onClick: () => change(next => { next.resources.push({ id: 'resource-' + Date.now().toString(36), name: '新资源', kind: 'local', locator: '', auth: { method: 'none', username: '' }, ceiling: [] }) }) }, '添加资源')),
          draft.resources.length === 0 ? h('p', { className: 'bp-hint' }, '尚未配置资源。添加并应用 Git 仓库地址后，提交的任务会直接使用这些仓库。') : null,
          draft.resources.map(resource => {
            const type = view.resourceTypes[resource.kind] || { actions: [], label: resource.kind }
            const appliedResource = view.applied?.resources?.find(item => item.id === resource.id)
            const checked = view.appliedCheck?.resources?.[resource.id]
            return h('div', { key: resource.id, className: 'bp-subdetails', open: true },
              h('div', { className: 'bp-row', style: { justifyContent: 'space-between' } },
                h('strong', null, resource.name || '未命名资源'),
                h('button', { type: 'button', className: 'bp-btn danger', onClick: () => change(next => { next.resources = next.resources.filter(item => item.id !== resource.id) }) }, '移除'),
              ),
              h('div', { className: 'bp-grid2', style: { marginTop: '8px' } },
                h(Field, { label: '名称' }, h(TextInput, { value: resource.name, onChange: value => change(next => { next.resources.find(item => item.id === resource.id).name = value }) })),
                h(Field, { label: '类型' }, h('select', { className: 'bp-select', value: resource.kind, onChange: e => change(next => { const item = next.resources.find(r => r.id === resource.id); item.kind = e.target.value; item.ceiling = [] }) },
                  Object.entries(view.resourceTypes).map(([key, item]) => h('option', { key, value: key }, item.label)),
                )),
                h(Field, { label: '地址', hint: type.locator || '资源位置' }, h(TextInput, { value: resource.locator, onChange: value => change(next => { next.resources.find(item => item.id === resource.id).locator = value }) })),
                h(Field, { label: '登录方式' }, h('select', { className: 'bp-select', value: resource.auth.method, onChange: e => change(next => { next.resources.find(item => item.id === resource.id).auth.method = e.target.value }) },
                  h('option', { value: 'none' }, '无需登录'), h('option', { value: 'token' }, '访问令牌'), h('option', { value: 'basic' }, '用户名与口令'),
                )),
                resource.auth.method === 'basic' ? h(Field, { label: '用户名' }, h(TextInput, { value: resource.auth.username || '', onChange: value => change(next => { next.resources.find(item => item.id === resource.id).auth.username = value }) })) : h('div', null),
              ),
              resource.auth.method !== 'none' && appliedResource ? h('div', { className: 'bp-row', style: { marginTop: '6px' } },
                h('input', { className: 'bp-input', type: 'password', autoComplete: 'new-password', placeholder: '输入凭据（只提交给 DSH 凭据服务）', value: secrets[resource.id] || '', onChange: e => setSecrets(current => ({ ...current, [resource.id]: e.target.value })) }),
                h('button', { type: 'button', className: 'bp-btn', disabled: busy || !(secrets[resource.id] || '').trim(), onClick: () => saveSecret(resource, secrets[resource.id]) }, '保存凭据'),
                h('button', { type: 'button', className: 'bp-btn danger', disabled: busy, onClick: () => removeSecret(resource) }, '清除凭据'),
              ) : resource.auth.method !== 'none' ? h('p', { className: 'bp-hint' }, '应用节点配置后，才能为这个资源单独保存凭据。') : null,
              h('div', { style: { marginTop: '8px' } }, h('span', { className: 'bp-hint' }, '节点最多允许：'), type.actions.map(action => h('label', { key: action, className: 'bp-check', style: { marginRight: '12px' } },
                h('input', { type: 'checkbox', checked: resource.ceiling.some(item => item.action === action), onChange: e => toggleGrant(resource, action, e.target.checked) }), view.actions[action]?.label || action,
              ))),
              h('div', { className: 'bp-row', style: { marginTop: '8px' } },
                checked ? h(Badge, { tone: checked.status === 'ok' ? 'ok' : 'bad' }, checked.status === 'ok' ? '资源检查通过' : '资源不可用') : h(Badge, { tone: 'warn' }, '尚未检查'),
                appliedResource ? h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: () => checkForResource(resource.id) }, '检查资源') : h('span', { className: 'bp-hint' }, '应用后可单独检查资源。'),
                checked?.message ? h('span', { className: 'bp-hint' }, checked.message) : null,
              ),
              checked?.verification ? h(ResourceVerification, { verification: checked.verification, actions: view.actions }) : null,
            )
          }),
        ),
        h('div', { className: 'bp-card' },
          h('div', { className: 'bp-row', style: { justifyContent: 'space-between' } }, h('h3', { style: { margin: 0 } }, '自检结果'), h(Badge, { tone: view.check?.ok ? 'ok' : view.check?.canStart ? 'warn' : 'bad' }, view.check ? (view.check.ok ? '通过' : view.check.canStart ? '受限' : '未通过') : '未检查')),
          view.check ? h('div', null,
            (view.check.items || []).length === 0 ? h('p', { className: 'bp-hint' }, '没有发现问题。') : (view.check.items || []).map((item, index) => h('div', { key: index, className: 'bp-row', style: { alignItems: 'flex-start', marginTop: '6px' } }, h(Badge, { tone: item.blocking ? 'bad' : item.severity === 'info' ? 'info' : 'warn' }, item.code), h('span', null, item.message))),
            h('p', { className: 'bp-hint' }, '检查时间 ' + fmtTime(view.check.checkedAt) + ' · 对应修订 ' + view.check.revision),
          ) : h('p', { className: 'bp-hint' }, '自检尚未执行。保存并自检会检查本机目录、监听配置、资源可达性和模型。'),
        ),
        h('div', { className: 'bp-actions' },
          h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: () => act(saveDraft, '节点配置草稿已保存。') }, '保存草稿'),
          h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: saveAndCheck }, busy ? '正在检查…' : '保存并自检'),
          h('button', { type: 'button', className: 'bp-btn primary', disabled: busy || dirty || !view.check || view.check.revision !== draft.revision, onClick: apply }, '应用配置'),
          h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: load }, '重新读取'),
        ),
      )
    }

    function WorkflowConfigurationPanel({ notify, setError }) {
      const [data, setData] = useState(null)
      const [node, setNode] = useState(null)
      const [selectedId, setSelectedId] = useState('')
      const [editor, setEditor] = useState(null)
      const [aiPrompt, setAiPrompt] = useState('')
      const [busy, setBusy] = useState(false)
      const load = useCallback(async (preferId = '') => {
        try {
          const [workflows, nodeView] = await Promise.all([rpc('workflows.list'), rpc('nodeConfiguration.get')])
          setData(workflows); setNode(nodeView)
          const target = preferId || selectedId
          const record = workflows.workflows.find(item => item.id === target)
          if (record) { setSelectedId(record.id); setEditor(clone(record.draft)) }
        } catch (error) { setError(error.message) }
      }, [selectedId])
      useEffect(() => { load() }, [])
      const choose = record => { setSelectedId(record.id); setEditor(clone(record.draft)) }
      const startNew = () => { setSelectedId(''); setEditor({ name: '', description: '', resources: [], permissions: [] }) }
      const change = mutate => setEditor(current => { const next = clone(current); mutate(next); return next })
      const save = async () => {
        const result = await rpc('workflow.save', { workflow: editor, expectedRevision: editor.revision })
        setSelectedId(result.id); setEditor(clone(result.draft)); return result
      }
      const act = async (fn, message) => {
        if (busy) return
        setError(''); setBusy(true)
        try { const result = await fn(); if (message) notify(message); await load(result?.id || selectedId) }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const saveAndCheck = () => {
        const needsWriteConfirm = workflowNeedsWriteConfirm(editor, node)
        if (needsWriteConfirm && !confirmWriteActions()) return
        act(async () => {
          const saved = await save()
          const check = await rpc('workflow.check', { id: saved.id, ...(needsWriteConfirm ? { confirmWriteActions: true } : {}) })
          return { ...check, id: saved.id }
        }, '工作流当前版本已检查。')
      }
      const publish = () => {
        const needsWriteConfirm = workflowNeedsWriteConfirm(editor, node)
        if (needsWriteConfirm && !confirmWriteActions()) return
        act(async () => {
          const saved = await save()
          const check = await rpc('workflow.check', { id: saved.id, ...(needsWriteConfirm ? { confirmWriteActions: true } : {}) })
          if (!check.ok) throw new Error(check.blockers?.[0]?.message || '自检未通过，不能发布。')
          const result = await rpc('workflow.publish', { id: saved.id }); return result
        }, '工作流已发布；只有当前自检有效的已发布版本会被任务选择。')
      }
      const compose = async () => {
        if (busy || !aiPrompt.trim()) return
        setError(''); setBusy(true)
        try {
          const result = await rpc('workflow.compose', { description: aiPrompt })
          setSelectedId(''); setEditor(clone(result.draft)); notify(result.note || 'AI 已生成草稿，仍需检查并发布。')
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      if (!data || !node) return h('div', { className: 'bp-card bp-empty' }, '正在读取工作流配置…')
      const resources = node.applied?.resources || []
      const record = data.workflows.find(item => item.id === selectedId)
      const hasPermission = (resourceId, action) => (editor?.permissions || []).some(item => item.resourceId === resourceId && item.action === action)
      const toggleResource = (id, enabled) => change(next => {
        next.resources = enabled ? [...new Set([...(next.resources || []), id])] : (next.resources || []).filter(item => item !== id)
        if (!enabled) next.permissions = (next.permissions || []).filter(item => item.resourceId !== id)
      })
      const togglePermission = (resourceId, action, enabled) => change(next => {
        next.permissions = enabled
          ? [...(next.permissions || []).filter(item => !(item.resourceId === resourceId && item.action === action)), { resourceId, action, scope: {}, required: action === 'read' }]
          : (next.permissions || []).filter(item => !(item.resourceId === resourceId && item.action === action))
      })
      const setRequired = (resourceId, action, required) => change(next => { const item = next.permissions.find(p => p.resourceId === resourceId && p.action === action); if (item) item.required = required })
      const actionLabel = action => data.actions[action]?.label || action
      return h('div', { className: 'bp-layout' },
        h('div', { className: 'bp-banner' }, '工作流配置是可选的高级功能；在「任务中心」提交普通任务仍只需名称和描述，不需要选择工作流。'),
        h('div', { className: 'bp-row' }, h('button', { type: 'button', className: 'bp-btn', onClick: startNew }, '+ 新建工作流'), h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: () => act(async () => { await load(); return null }) }, '刷新')),
        h('div', { className: 'bp-card' },
          h('h3', null, '用描述生成草稿'),
          h(TextArea, { value: aiPrompt, rows: 2, placeholder: '描述希望完成的事情，例如：读取这个仓库并产生修复方案，不提交也不推送。AI 只能从节点现有资源和动作中组合草稿。', onChange: setAiPrompt }),
          h('div', { className: 'bp-actions' }, h('button', { type: 'button', className: 'bp-btn', disabled: busy || !aiPrompt.trim(), onClick: compose }, busy ? '正在生成…' : '让 AI 配置草稿')),
          h('p', { className: 'bp-hint' }, '生成结果不会自动保存、授予权限或发布。若描述需要节点没有的能力，草稿会保留缺口，不能通过自检。'),
        ),
        h('div', { className: 'bp-card' },
          h('h3', null, '工作流列表'),
          data.workflows.length === 0 ? h('p', { className: 'bp-hint' }, '还没有工作流。工作流只引用节点资源，不在这里保存地址和凭据。') : h('div', { className: 'bp-list' }, data.workflows.map(item => h('button', { key: item.id, type: 'button', className: 'bp-pitem ' + (item.id === selectedId ? 'on' : ''), onClick: () => choose(item) },
            h('div', { className: 'bp-pname' }, item.draft.name || '未命名工作流'), h('div', { className: 'bp-pmeta' }, (item.published ? '已发布修订 ' + item.published.revision : '尚未发布') + ' · ' + (item.availability?.available ? '当前可用' : '当前不可用')),
          ))),
        ),
        !editor ? h('div', { className: 'bp-card bp-hint' }, '选择一个工作流，或新建一个草稿。') : h('div', null,
          h('div', { className: 'bp-card' },
            h('h3', null, editor.id ? '编辑工作流 · 草稿修订 ' + editor.revision : '新建工作流草稿'),
            h(Field, { label: '名称' }, h(TextInput, { value: editor.name, onChange: value => change(next => { next.name = value }) })),
            h(Field, { label: '描述' }, h(TextArea, { value: editor.description, rows: 3, onChange: value => change(next => { next.description = value }) })),
          ),
          h('div', { className: 'bp-card' },
            h('h3', null, '可用资源'),
            resources.length === 0 ? h('p', { className: 'bp-hint' }, '节点还没有已应用的资源，请先到节点配置页面添加并应用。') : resources.map(resource => h('div', { key: resource.id, style: { marginBottom: '10px' } },
              h(Check, { checked: (editor.resources || []).includes(resource.id), label: resource.name + ' · ' + (node.resourceTypes[resource.kind]?.label || resource.kind), onChange: value => toggleResource(resource.id, value) }),
              (editor.resources || []).includes(resource.id) ? h('div', { style: { marginLeft: '24px', marginTop: '4px' } }, (node.resourceTypes[resource.kind]?.actions || []).map(action => {
                const allowed = (resource.ceiling || []).some(item => item.action === action)
                const selected = hasPermission(resource.id, action)
                return h('div', { key: action, className: 'bp-row', style: { marginTop: '4px' } },
                  h('label', { className: 'bp-check' }, h('input', { type: 'checkbox', checked: selected, onChange: e => togglePermission(resource.id, action, e.target.checked) }), actionLabel(action)),
                  selected ? h('label', { className: 'bp-check' }, h('input', { type: 'checkbox', checked: (editor.permissions || []).find(item => item.resourceId === resource.id && item.action === action)?.required === true, onChange: e => setRequired(resource.id, action, e.target.checked) }), '必需') : null,
                  h(Badge, { tone: allowed ? 'ok' : 'bad' }, allowed ? '节点允许' : '节点上限不允许'),
                )
              })) : null,
            )),
            h('p', { className: 'bp-hint' }, '节点上限是最大授权；工作流只能收窄。必需能力不可用时不能发布，可选能力不可用时会被明确收窄。写入能力必须经实际验证，不会因平台声称有权限就视为通过。通用执行器没有强制的动作白名单，只以提示约束写入与发布类动作，工作流任务只在可信节点使用。'),
          ),
          record ? h('div', { className: 'bp-card' },
            h('h3', null, '自检与发布'),
            record.published ? h('p', { className: 'bp-hint' }, '已发布修订 ' + record.published.revision + '。编辑当前草稿不会改动已发布版本或正在执行的任务。') : h('p', { className: 'bp-hint' }, '尚未发布。草稿可以自由保存，但不会出现在任务选择中。'),
            h('div', { className: 'bp-row' }, h(Badge, { tone: record.draftCheck?.ok ? 'ok' : record.draftCheck ? 'bad' : 'warn' }, record.draftCheck ? (record.draftCheck.ok ? '草稿自检通过' : '草稿自检未通过') : '草稿尚未检查'), record.availability ? h(Badge, { tone: record.availability.available ? 'ok' : 'warn' }, record.availability.available ? '已发布版本当前可用' : '已发布版本当前不可用') : null),
            (record.draftCheck?.blockers || []).map((item, index) => h('div', { key: index, className: 'bp-banner err', style: { marginTop: '8px' } }, item.message)),
            (record.draftCheck?.narrowed || []).map((item, index) => h('div', { key: index, className: 'bp-banner', style: { marginTop: '8px' } }, '已收窄：' + item.message)),
            (record.draftCheck?.effective || []).length ? h('p', { className: 'bp-hint' }, '实际授权：' + record.draftCheck.effective.map(item => actionLabel(item.action)).join('、')) : h('p', { className: 'bp-hint' }, '当前没有已证明的实际授权。'),
            (record.draftCheck?.resourceWarnings || []).map((item, index) => h('div', { key: index, className: 'bp-banner warn', style: { marginTop: '8px' } }, item.message || item)),
            (editor.resources || []).map(resourceId => {
              const verification = node.appliedCheck?.resources?.[resourceId]?.verification
              if (!verification) return null
              const applied = resources.find(item => item.id === resourceId)
              return h('div', { key: resourceId, style: { marginTop: '10px' } },
                h('div', { className: 'bp-hint', style: { fontWeight: 600 } }, (applied?.name || resourceId) + ' · 写入能力真实验证'),
                h(ResourceVerification, { verification, actions: data.actions || node.actions }),
              )
            }),
            (record.availability?.blockers || []).length && record.published ? h('p', { className: 'bp-hint' }, '当前不可用：' + record.availability.blockers.map(item => item.message).join('；')) : null,
          ) : null,
          h('div', { className: 'bp-actions' },
            h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: () => act(async () => { const result = await save(); return result }, '工作流草稿已保存。') }, '保存草稿'),
            h('button', { type: 'button', className: 'bp-btn', disabled: busy || !editor.id, onClick: saveAndCheck }, busy ? '正在检查…' : '自检'),
            h('button', { type: 'button', className: 'bp-btn primary', disabled: busy || !editor.id, onClick: publish }, '自检并发布'),
            editor.id ? h('button', { type: 'button', className: 'bp-btn danger', disabled: busy, onClick: () => act(async () => { const result = await rpc('workflow.archive', { id: editor.id }); setEditor(null); return result }, '工作流已归档。') }, '归档') : null,
          ),
        ),
        h(WorkflowRunPanel, { notify, setError }),
      )
    }

    const workflowNeedsWriteConfirm = (editor, node) => (editor?.permissions || []).some(permission => {
      const resource = (node?.applied?.resources || []).find(item => item.id === permission.resourceId)
      if (!resource) return false
      const allowed = WRITE_VERIFICATION_ACTIONS[resource.kind] || VERIFIABLE_ACTIONS_FALLBACK
      if (!allowed.includes(permission.action)) return false
      if (!(resource.ceiling || []).some(item => item.action === permission.action)) return false
      const check = node?.appliedCheck?.resources?.[permission.resourceId]
      return !(check?.status === 'ok' && (check?.provenActions || []).includes(permission.action))
    })

    function WorkflowRunPanel({ notify, setError }) {
      const [list, setList] = useState([])
      const [workflowId, setWorkflowId] = useState('')
      const [title, setTitle] = useState('')
      const [description, setDescription] = useState('')
      const [busy, setBusy] = useState(false)
      const refresh = useCallback(async () => {
        try {
          const data = await rpc('workflows.list')
          const available = data.workflows.filter(item => item.published && item.availability?.available)
          setList(available); setWorkflowId(current => available.some(item => item.id === current) ? current : (available[0]?.id || ''))
        } catch (error) { setError(error.message) }
      }, [])
      useEffect(() => { refresh() }, [])
      const record = list.find(item => item.id === workflowId)
      const submit = async () => {
        if (!record || busy) return
        setError(''); setBusy(true)
        try {
          const task = await rpc('node.task.submit', { title, description, workflowId: record.id })
          notify('工作流任务 ' + task.taskId + ' 已提交，可在“任务中心”查看。')
          setTitle(''); setDescription('')
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      return h('div', { className: 'bp-card' },
        h('div', { className: 'bp-row', style: { justifyContent: 'space-between' } }, h('h3', { style: { margin: 0 } }, '执行已发布的工作流'), h('button', { type: 'button', className: 'bp-btn', onClick: refresh }, '刷新可用列表')),
        list.length === 0 ? h('p', { className: 'bp-hint' }, '当前没有通过自检且已发布的工作流。请先生成草稿、自检并发布。') : h('div', null,
          h('div', { className: 'bp-grid2' },
            h(Field, { label: '工作流', hint: '任务会固定这个发布版本。' }, h('select', { className: 'bp-select', value: workflowId, onChange: e => setWorkflowId(e.target.value) }, list.map(item => h('option', { key: item.id, value: item.id }, item.published.name + ' · 修订 ' + item.published.revision)))),
            h(Field, { label: '任务名称' }, h(TextInput, { value: title, onChange: setTitle, placeholder: '例如：检查源码' })),
          ),
          h(Field, { label: '任务描述' }, h(TextArea, { value: description, rows: 3, onChange: setDescription })),
          h('p', { className: 'bp-hint' }, '任务由当前节点的 DSH Agent 执行，固定该发布版本，只使用该工作流选中的资源；工作流任务只在当前节点执行，不自动转发。'),
          h('div', { className: 'bp-actions' }, h('button', { type: 'button', className: 'bp-btn primary', disabled: busy || !record || !title.trim() || !description.trim(), onClick: submit }, busy ? '正在提交…' : '提交工作流任务')),
        ),
      )
    }

    function MainPanelView() {
      return h('div', { className: 'bp-main-scroll' }, h(View, { standalone: true }))
    }

    function View({ standalone = false } = {}) {
      const [tab, setTab] = useState('tasks')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const notify = message => { setNotice(message); setError('') }
      const rootClass = standalone ? 'bp-root bp-main-page' : 'bp-root'
      const tabs = [['tasks', '任务中心'], ['nodeConfig', '节点配置'], ['workflows', '工作流配置']]
      return h('div', { className: rootClass },
        h('style', null, css),
        h('div', { className: 'bp-head' },
          h('div', null,
            h('h2', { className: 'bp-title' }, 'dsh-dev-worker-mesh'),
            h('p', { className: 'bp-sub' }, '节点任务、节点配置与可选工作流。普通任务提交不需要选择工作流或执行方式。'),
          ),
        ),
        error ? h('div', { className: 'bp-banner err' }, error) : null,
        notice ? h('div', { className: 'bp-banner ok' }, notice) : null,
        h('div', { className: 'bp-tabs', role: 'tablist', 'aria-label': 'dsh-dev-worker-mesh 页面' },
          tabs.map(([id, label]) => h('button', {
            key: id, type: 'button', role: 'tab',
            className: 'bp-tab ' + (tab === id ? 'on' : ''),
            'aria-selected': tab === id,
            onClick: () => setTab(id),
          }, label)),
        ),
        tab === 'tasks'
          ? h(TaskCenterPanel, { notify, setError })
          : tab === 'nodeConfig'
          ? h(NodeConfigurationPanel, { notify, setError })
          : h(WorkflowConfigurationPanel, { notify, setError }),
      )
    }


    return {
      name: 'dsh-dev-worker-mesh-client',
      inject: ['slots', 'connection'],
      apply(ctx) {
        connection = ctx.connection
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-dev-worker-mesh',
          order: 30,
          label: () => 'dsh-dev-worker-mesh',
        }, View))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'dsh-dev-worker-mesh',
          order: 30,
        }, DevWorkerMeshIcon))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 30,
          label: () => 'dsh-dev-worker-mesh',
        }, DevWorkerMeshIcon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, MainPanelView))
      },
    }
  },
})
