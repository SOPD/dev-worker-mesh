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
      if (!result?.ok) { const failure = new Error(result?.error?.message || '请求失败'); failure.code = result?.error?.code; throw failure }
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
      .bp-root{box-sizing:border-box;width:100%;max-width:1080px;margin:0 auto;padding:18px 16px 48px;color:var(--dsw-alias-label-primary);font:14px/1.6 inherit;}
      .bp-main-scroll{box-sizing:border-box;flex:1 1 auto;width:100%;height:100%;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent;}
      .bp-main-scroll::-webkit-scrollbar{width:10px;height:10px;}
      .bp-main-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border:3px solid transparent;border-radius:999px;background-clip:content-box;}
      .bp-main-scroll::-webkit-scrollbar-track{background:transparent;}
      .bp-root.bp-main-page{padding-top:calc(var(--dsh-frame-top-clearance,0px) + 22px);padding-bottom:56px;}
      .bp-root *{box-sizing:border-box;}
      .bp-page-head{display:flex;gap:16px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;margin-bottom:14px;}
      .bp-page-head-main{min-width:0;flex:1 1 280px;}
      .bp-page-title{font-size:22px;font-weight:650;margin:0 0 4px;line-height:1.3;letter-spacing:-.02em;}
      .bp-page-sub{color:var(--dsw-alias-label-secondary);margin:0;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
      .bp-page-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}
      .bp-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;}
      .bp-row-between{justify-content:space-between;}
      .bp-stack{display:flex;flex-direction:column;gap:12px;min-width:0;}
      .bp-tabs{display:inline-flex;gap:4px;padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);margin:0 0 16px;max-width:100%;overflow-x:auto;}
      .bp-tab{background:transparent;border:1px solid transparent;border-radius:8px;padding:5px 14px;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-weight:500;white-space:nowrap;}
      .bp-tab:hover{color:var(--dsw-alias-label-primary);}
      .bp-tab.on{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary);font-weight:600;}
      .bp-card{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px;min-width:0;}
      .bp-card h3{font-size:15px;margin:0 0 10px;}
      .bp-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;margin-bottom:12px;}
      .bp-section-head-main{flex:1 1 220px;min-width:0;}
      .bp-section-head h3{margin:0;}
      .bp-section-desc{margin:4px 0 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
      .bp-section-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
      .bp-setting{display:flex;flex-direction:column;min-width:0;margin:0;}
      .bp-setting + .bp-setting{border-top:1px solid var(--dsw-alias-border-l1);margin-top:10px;padding-top:10px;}
      .bp-setting-line{display:flex;align-items:center;justify-content:space-between;gap:10px 20px;min-width:0;}
      .bp-setting-title{flex:1 1 160px;min-width:0;font-size:13px;font-weight:600;line-height:1.45;color:var(--dsw-alias-label-primary);}
      .bp-setting-control{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 1 min(100%,420px);width:100%;min-width:0;flex-wrap:wrap;}
      .bp-setting-control-stack{flex-direction:column;align-items:flex-end;gap:4px;}
      .bp-setting-control > .bp-input,.bp-setting-control > .bp-select,.bp-setting-control > .bp-area{width:100%;min-width:0;}
      .bp-setting-hint{margin:5px 0 0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;}
      .bp-setting-detail{margin-top:8px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;}
      .bp-setting-expand{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;}
      .bp-setting-expand::after{content:'';width:6px;height:6px;margin-top:-3px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg);}
      .bp-setting-expand[aria-expanded="true"]::after{transform:rotate(-135deg);margin-top:2px;}
      .bp-setting-expand:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}
      .bp-setting-expand:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
      .bp-switch{position:relative;display:inline-flex;flex:none;width:36px;height:20px;cursor:pointer;}
      .bp-switch input{position:absolute;inset:0;z-index:1;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;}
      .bp-switch-track{position:absolute;inset:0;border-radius:999px;background:var(--dsw-alias-border-l2);transition:background .15s ease;}
      .bp-switch-track::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .15s ease;}
      .bp-switch input:checked + .bp-switch-track{background:var(--dsw-alias-brand-primary);}
      .bp-switch input:checked + .bp-switch-track::after{transform:translateX(16px);}
      .bp-switch input:focus-visible + .bp-switch-track{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
      .bp-switch input:disabled + .bp-switch-track{opacity:.45;cursor:not-allowed;}
      .bp-subcard{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:12px;min-width:0;}
      .bp-subcard + .bp-subcard{margin-top:10px;}
      .bp-subcard h4{margin:0 0 8px;font-size:13px;font-weight:600;}
      .bp-setting + .bp-subcard{margin-top:10px;}
      .bp-hint{display:block;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary);}
      .bp-hint.bp-line{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      p.bp-hint{margin:6px 0 0;}
      .bp-mono{font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;}
      .bp-badge{display:inline-flex;align-items:center;border-radius:999px;padding:1px 8px;font-size:12px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap;}
      .bp-badge.ok{color:var(--dsw-alias-state-success-primary);border-color:currentColor;}
      .bp-badge.bad{color:var(--dsw-alias-state-error-primary);border-color:currentColor;}
      .bp-badge.warn{color:var(--dsw-alias-state-warn-primary);border-color:currentColor;}
      .bp-badge.info{color:var(--dsw-alias-brand-primary);border-color:currentColor;}
      .bp-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 12px;cursor:pointer;font:inherit;line-height:1.45;white-space:nowrap;}
      .bp-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);}
      .bp-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font-weight:600;}
      .bp-btn.ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary);}
      .bp-btn.ghost:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}
      .bp-btn.danger{color:var(--dsw-alias-state-error-primary);}
      .bp-btn.primary.bp-danger-solid{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-bg-base);}
      .bp-btn.sm{padding:3px 8px;font-size:12px;border-radius:7px;}
      .bp-btn:disabled{opacity:.45;cursor:not-allowed;}
      .bp-input,.bp-select,.bp-area{width:100%;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);padding:7px 9px;font:inherit;outline:none;}
      .bp-input:focus,.bp-select:focus,.bp-area:focus{border-color:var(--dsw-alias-brand-primary);}
      .bp-area{min-height:74px;resize:vertical;font:inherit;font-size:13px;line-height:1.55;}
      .bp-check{display:inline-flex;align-items:center;gap:7px;cursor:pointer;user-select:none;}
      .bp-banner{border-radius:9px;padding:9px 12px;margin-bottom:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-size:13px;}
      .bp-banner.err{color:var(--dsw-alias-state-error-primary);border-color:currentColor;}
      .bp-banner.ok{color:var(--dsw-alias-state-success-primary);border-color:currentColor;}
      .bp-banner.warn{color:var(--dsw-alias-state-warn-primary);border-color:currentColor;}
      .bp-banner.inline{margin-bottom:0;}
      .bp-kv{display:grid;grid-template-columns:104px minmax(0,1fr);gap:4px 10px;font-size:13px;margin:0;}
      .bp-kv dt{color:var(--dsw-alias-label-secondary);}
      .bp-kv dd{margin:0;word-break:break-all;}
      .bp-empty{color:var(--dsw-alias-label-secondary);padding:24px 18px;text-align:center;font-size:13px;}
      .bp-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;}
      .bp-actions-right{justify-content:flex-end;}
      .bp-sr-only{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;}
      .bp-tab:focus-visible,.bp-btn:focus-visible,.bp-filter-tab:focus-visible,.bp-node-nav-item:focus-visible,.bp-wf-item:focus-visible,.bp-task-card:focus-visible,.bp-resource-toggle:focus-visible,.bp-flow-nodecard:focus-visible,.bp-flow-edge-label:focus-visible,.bp-flow-outcome-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
      .bp-task-center{container-type:inline-size;display:flex;flex-direction:column;min-width:0;}
      .bp-composer{margin:12px 0 14px;}
      .bp-filter-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 10px;}
      .bp-filter-tab{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);padding:4px 11px;font:inherit;font-size:12px;cursor:pointer;}
      .bp-filter-tab:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);}
      .bp-filter-tab.on{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font-weight:600;}
      .bp-filter-tab.on .bp-filter-count{color:inherit;opacity:.82;}
      .bp-filter-count{font-size:11px;color:var(--dsw-alias-label-secondary);}
      .bp-task-controls{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px;}
      .bp-task-search{flex:1 1 240px;max-width:420px;min-width:0;}
      .bp-task-result{margin-left:auto;}
      .bp-task-workspace{display:grid;grid-template-columns:minmax(230px,310px) minmax(0,1fr);gap:12px;align-items:start;}
      .bp-task-list-pane{display:flex;flex-direction:column;gap:8px;min-width:0;}
      .bp-task-card{display:block;width:100%;text-align:left;cursor:pointer;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:11px 12px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;}
      .bp-task-card:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);}
      .bp-task-card.on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 1px 2px rgba(0,0,0,.08);}
      .bp-task-card-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;}
      .bp-task-title{font-weight:650;font-size:14px;line-height:1.4;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);}
      .bp-task-summary{font-size:12px;color:var(--dsw-alias-label-secondary);margin:7px 0 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;}
      .bp-task-card-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:7px;}
      .bp-task-placeholder{padding:32px 18px;text-align:center;color:var(--dsw-alias-label-secondary);}
      .bp-task-placeholder h3{color:var(--dsw-alias-label-primary);}
      .bp-task-detail{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:16px;min-width:0;}
      .bp-task-detail-head{display:flex;flex-direction:column;gap:7px;}
      .bp-task-detail-title{margin:0;font-size:20px;line-height:1.35;letter-spacing:-.01em;overflow-wrap:anywhere;}
      .bp-task-id-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
      .bp-task-meta{display:flex;gap:5px 12px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:12px;}
      .bp-task-back{display:none;align-self:flex-start;}
      .bp-task-section{border-top:1px solid var(--dsw-alias-border-l1);margin-top:14px;padding-top:13px;}
      .bp-task-section h3{font-size:13px;margin:0 0 8px;}
      .bp-task-section p{font-size:13px;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;}
      .bp-task-file{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);}
      .bp-task-file + .bp-task-file{margin-top:6px;}
      .bp-task-file-main{min-width:0;flex:1 1 160px;overflow-wrap:anywhere;}
      .bp-task-file-name{font-size:13px;font-weight:600;}
      .bp-task-file-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px;}
      @container (max-width: 820px){
        .bp-task-workspace{grid-template-columns:1fr;}
        .bp-task-workspace .bp-task-detail-pane{display:none;}
        .bp-task-workspace.has-detail .bp-task-list-pane{display:none;}
        .bp-task-workspace.has-detail .bp-task-detail-pane{display:block;}
        .bp-task-back{display:inline-flex;}
      }
      @container (max-width: 520px){
        .bp-task-detail{padding:13px;}
        .bp-kv{grid-template-columns:88px minmax(0,1fr);}
      }
      .bp-workflow-page{container-type:inline-size;display:flex;flex-direction:column;min-width:0;}
      .bp-workflow{display:grid;grid-template-columns:minmax(220px,280px) minmax(0,1fr);gap:14px;align-items:start;}
      .bp-wf-side{display:flex;flex-direction:column;gap:8px;min-width:0;}
      .bp-wf-side-title{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:2px 2px 0;}
      .bp-wf-item{display:flex;flex-direction:column;gap:7px;width:100%;text-align:left;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:11px 12px;color:inherit;font:inherit;cursor:pointer;}
      .bp-wf-item:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);}
      .bp-wf-item.on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 1px 2px rgba(0,0,0,.08);}
      .bp-wf-item-name{font-size:14px;font-weight:600;line-height:1.4;overflow-wrap:anywhere;}
      .bp-wf-item-badges{display:flex;gap:5px;flex-wrap:wrap;}
      .bp-wf-side-empty{padding:14px 12px;}
      .bp-wf-main{display:flex;flex-direction:column;gap:12px;min-width:0;}
      .bp-wf-editor-head{display:flex;flex-direction:column;gap:10px;}
      .bp-wf-editor-top{display:flex;gap:12px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;}
      .bp-wf-editor-title{font-size:17px;font-weight:650;margin:0;line-height:1.35;overflow-wrap:anywhere;}
      .bp-wf-editor-badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;}
      .bp-wf-editor-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}
      .bp-seg{display:inline-flex;gap:3px;padding:3px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-2);max-width:100%;flex-wrap:wrap;}
      .bp-seg-btn{border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:4px 12px;font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;}
      .bp-seg-btn:hover{border-color:var(--dsw-alias-border-l2);}
      .bp-seg-btn.on{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-weight:600;}
      .bp-seg-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
      .bp-wf-back{display:none;align-self:flex-start;}
      .bp-wf-empty{padding:32px 18px;text-align:center;}
      .bp-wf-empty h3{color:var(--dsw-alias-label-primary);}
      .bp-flow-overview{min-width:0;}
      .bp-flow-overview-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:4px;}
      .bp-flow-overview-scroll{overflow-x:auto;overflow-y:hidden;padding:4px 2px 8px;overscroll-behavior:contain;}
      .bp-flow-branch{display:flex;flex-direction:row;align-items:center;min-width:0;}
      .bp-flow-nodecard{display:flex;flex-direction:column;align-items:flex-start;gap:4px;flex:none;max-width:190px;text-align:left;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;padding:8px 10px;cursor:pointer;}
      .bp-flow-nodecard:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);}
      .bp-flow-nodecard.on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 1px 2px rgba(0,0,0,.08);}
      .bp-flow-nodecard-root{border:1px solid var(--dsw-alias-brand-primary);border-radius:999px;color:var(--dsw-alias-brand-primary);font-size:11px;line-height:1.4;padding:1px 8px;}
      .bp-flow-nodecard-name{font-size:13px;font-weight:600;line-height:1.35;overflow-wrap:anywhere;}
      .bp-flow-nodecard-meta{font-size:11px;color:var(--dsw-alias-label-secondary);}
      .bp-flow-branches{display:flex;flex-direction:column;justify-content:center;gap:8px;align-self:stretch;margin-left:14px;padding:6px 0 6px 14px;border-left:2px solid var(--dsw-alias-border-l1);}
      .bp-flow-edge{display:flex;flex-direction:row;align-items:center;min-width:0;}
      .bp-flow-edge-label{flex:none;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.45;padding:3px 10px;cursor:pointer;}
      .bp-flow-edge-label:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);}
      .bp-flow-edge-label.on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary);font-weight:600;}
      .bp-flow-edge-line{flex:none;width:14px;border-top:2px solid var(--dsw-alias-border-l1);}
      .bp-flow-inspector{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);padding:12px;margin-top:12px;min-width:0;}
      .bp-flow-inspector-source{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary);padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l1);}
      .bp-flow-inspector-source strong{color:var(--dsw-alias-label-primary);font-weight:600;overflow-wrap:anywhere;}
      .bp-flow-outcomes{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px;}
      .bp-flow-outcome-chip{display:inline-flex;align-items:center;gap:6px;max-width:280px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-size:12px;line-height:1.45;padding:5px 12px;cursor:pointer;}
      .bp-flow-outcome-chip:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);}
      .bp-flow-outcome-chip.on{border-color:var(--dsw-alias-brand-primary);box-shadow:0 1px 2px rgba(0,0,0,.08);}
      .bp-flow-outcome-chip-label{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .bp-flow-outcome-chip-dest{color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .bp-flow-outcome-chip.on .bp-flow-outcome-chip-dest{color:var(--dsw-alias-brand-primary);}
      .bp-flow-chip-session{flex:none;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.4;padding:1px 7px;white-space:nowrap;}
      .bp-flow-outcome-edit{margin-top:12px;border-top:1px dashed var(--dsw-alias-border-l1);padding-top:12px;}
      .bp-flow-outcome-edit-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;}
      .bp-flow-subtree{margin-top:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:10px;}
      .bp-resource-block{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);padding:10px 12px;}
      .bp-resource-block + .bp-resource-block{margin-top:8px;}
      .bp-resource-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}
      .bp-resource-head .bp-check{font-weight:600;}
      .bp-resource-matrix{margin-top:10px;}
      .bp-perm-wrap{overflow-x:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base);}
      .bp-perm-table{width:100%;border-collapse:collapse;font-size:13px;min-width:420px;}
      .bp-perm-table th{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-align:left;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);white-space:nowrap;}
      .bp-perm-table td{padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);vertical-align:middle;}
      .bp-perm-table tr:last-child td{border-bottom:0;}
      .bp-perm-table th:first-child,.bp-perm-table td:first-child{padding-left:12px;}
      @container (max-width: 860px){
        .bp-workflow{grid-template-columns:1fr;}
        .bp-workflow.has-editor .bp-wf-side{display:none;}
        .bp-workflow:not(.has-editor) .bp-wf-main{display:none;}
        .bp-wf-back{display:inline-flex;}
      }
      .bp-node{container-type:inline-size;}
      .bp-lifecycle{position:sticky;top:var(--dsh-frame-top-clearance,0px);z-index:5;display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 14px;margin:0 0 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 2px 8px rgba(0,0,0,.08);}
      .bp-lifecycle-info{display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0;flex:1 1 260px;}
      .bp-lifecycle-info > div{min-width:0;flex:1 1 200px;}
      .bp-lifecycle-text{font-weight:600;font-size:13px;}
      .bp-lifecycle-hint{display:block;font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .bp-lifecycle-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}
      .bp-node-layout{display:grid;grid-template-columns:168px minmax(0,1fr);gap:14px;align-items:start;}
      .bp-node-nav{display:flex;flex-direction:column;gap:2px;position:sticky;top:calc(var(--dsh-frame-top-clearance,0px) + 72px);padding:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);}
      .bp-node-nav-item{display:flex;align-items:center;text-align:left;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);padding:8px 10px;font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;}
      .bp-node-nav-item:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}
      .bp-node-nav-item.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600;}
      .bp-node-content{display:flex;flex-direction:column;gap:12px;min-width:0;}
      .bp-resource-item{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base);overflow:hidden;}
      .bp-resource-item + .bp-resource-item{margin-top:8px;}
      .bp-resource-summary{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:10px 12px;}
      .bp-resource-toggle{display:flex;gap:8px;align-items:center;flex:1 1 220px;min-width:0;background:transparent;border:0;padding:0;color:inherit;font:inherit;text-align:left;cursor:pointer;}
      .bp-resource-toggle-name{font-weight:600;font-size:13px;overflow-wrap:anywhere;}
      .bp-resource-toggle-caret{display:inline-block;width:14px;color:var(--dsw-alias-label-secondary);font-size:11px;}
      .bp-resource-body{padding:12px;border-top:1px solid var(--dsw-alias-border-l1);}
      .bp-peer-discovery{margin-top:8px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);min-width:0;}
      .bp-peer-workflows{display:flex;flex-direction:column;gap:4px;margin-top:4px;}
      .bp-peer-workflow{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0;}
      .bp-peer-workflow-name{font-size:12px;font-weight:600;overflow-wrap:anywhere;}
      .bp-block-list{display:flex;flex-direction:column;gap:6px;margin-top:10px;}
      .bp-block-item{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);}
      .bp-block-value{flex:1 1 160px;min-width:0;overflow-wrap:anywhere;}
      .bp-dialog-backdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:20px;}
      .bp-dialog-backdrop::before{content:'';position:absolute;inset:0;background:var(--dsw-alias-bg-overlay);opacity:.55;}
      .bp-dialog{position:relative;width:min(520px,100%);max-height:min(82vh,640px);overflow:auto;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:20px;box-shadow:0 16px 48px rgba(0,0,0,.28);}
      .bp-dialog-title{margin:0 0 8px;font-size:16px;font-weight:650;}
      .bp-dialog-message{margin:0;font-size:13px;line-height:1.65;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;}
      .bp-dialog-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:18px;}
      @container (max-width: 620px){
        .bp-setting-line{flex-wrap:wrap;align-items:flex-start;}
        .bp-setting-title{flex:1 1 100%;}
        .bp-setting-control{flex:1 1 100%;justify-content:space-between;}
        .bp-setting-control-stack{align-items:stretch;}
        .bp-setting-control > .bp-input,.bp-setting-control > .bp-select,.bp-setting-control > .bp-area{flex:1 1 auto;}
      }
      @container (max-width: 720px){
        .bp-node-layout{grid-template-columns:1fr;}
        .bp-node-nav{position:static;flex-direction:row;overflow-x:auto;gap:4px;}
        .bp-node-nav-item{padding:6px 10px;}
      }
      @media(max-width:520px){
        .bp-root{padding:14px 10px 32px;}
        .bp-card{padding:12px;}
        .bp-actions .bp-btn{flex:1 1 auto;}
        .bp-lifecycle{position:static;}
      }
    `


    function Field({ label, hint, children }) {
      return h('div', { className: 'bp-setting' },
        h('div', { className: 'bp-setting-line' },
          label ? h('span', { className: 'bp-setting-title' }, label) : null,
          h('div', { className: 'bp-setting-control' }, children),
        ),
        hint ? h('span', { className: 'bp-setting-hint' }, hint) : null,
      )
    }

    function OptionTabs({ value, options, onChange, ariaLabel }) {
      return h('div', { className: 'bp-seg', role: 'group', 'aria-label': ariaLabel },
        options.map(([optionValue, label]) => h('button', {
          key: optionValue,
          type: 'button',
          className: 'bp-seg-btn' + (value === optionValue ? ' on' : ''),
          'aria-pressed': value === optionValue,
          onClick: () => onChange(optionValue),
        }, label)),
      )
    }

    function ChoiceSetting({ label, hint, options, value, onChange, detail, ariaLabel }) {
      const [detailsOpen, setDetailsOpen] = useState(false)
      return h('div', { className: 'bp-setting' },
        h('div', { className: 'bp-setting-line' },
          h('span', { className: 'bp-setting-title' }, label),
          h('div', { className: 'bp-setting-control' },
            h(OptionTabs, { value, options, onChange, ariaLabel: ariaLabel || label }),
            detail
              ? h('button', { type: 'button', className: 'bp-setting-expand', 'aria-expanded': detailsOpen, 'aria-label': detailsOpen ? '收起说明' : '展开说明', title: detailsOpen ? '收起说明' : '展开说明', onClick: () => setDetailsOpen(open => !open) })
              : null,
          ),
        ),
        hint ? h('span', { className: 'bp-setting-hint' }, hint) : null,
        detail && detailsOpen ? h('div', { className: 'bp-setting-detail' }, detail) : null,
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

    function CheckField({ checked, onChange, label, hint, disabled }) {
      return h('label', { className: 'bp-setting' },
        h('span', { className: 'bp-setting-line' },
          h('span', { className: 'bp-setting-title' }, label),
          h('span', { className: 'bp-setting-control' },
            h('span', { className: 'bp-switch' },
              h('input', { type: 'checkbox', checked: checked === true, disabled, onChange: e => onChange(e.target.checked) }),
              h('span', { className: 'bp-switch-track', 'aria-hidden': 'true' }),
            ),
          ),
        ),
        hint ? h('span', { className: 'bp-setting-hint' }, hint) : null,
      )
    }

    function Badge({ children, tone }) {
      return h('span', { className: `bp-badge ${tone || ''}` }, children)
    }


    function PageHeader({ title, subtitle, children }) {
      return h('div', { className: 'bp-page-head' },
        h('div', { className: 'bp-page-head-main' },
          h('h2', { className: 'bp-page-title' }, title),
          subtitle ? h('p', { className: 'bp-page-sub' }, subtitle) : null,
        ),
        children ? h('div', { className: 'bp-page-actions' }, children) : null,
      )
    }

    function SectionCard({ title, description, actions, children, className }) {
      return h('section', { className: 'bp-card' + (className ? ' ' + className : '') },
        title || description || actions
          ? h('div', { className: 'bp-section-head' },
              h('div', { className: 'bp-section-head-main' },
                title ? h('h3', null, title) : null,
                description ? h('p', { className: 'bp-section-desc', title: typeof description === 'string' ? description : undefined }, description) : null,
              ),
              actions ? h('div', { className: 'bp-section-actions' }, actions) : null,
            )
          : null,
        children,
      )
    }

    function ConfirmDialog({ title, message, confirmLabel = '确认', cancelLabel = '取消', tone, onConfirm, onCancel }) {
      const dialogRef = useRef(null)
      const cancelRef = useRef(null)
      const cancelHandler = useRef(onCancel)
      cancelHandler.current = onCancel
      useEffect(() => {
        const previous = typeof document !== 'undefined' ? document.activeElement : null
        if (cancelRef.current) cancelRef.current.focus()
        const onKeyDown = event => {
          if (event.key === 'Escape') { event.preventDefault(); cancelHandler.current?.(); return }
          if (event.key !== 'Tab') return
          const root = dialogRef.current
          if (!root) return
          const focusable = Array.from(root.querySelectorAll('button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'))
          if (!focusable.length) { event.preventDefault(); return }
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
        }
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus()
        }
      }, [])
      return h('div', { className: 'bp-dialog-backdrop', onMouseDown: event => { if (event.target === event.currentTarget) onCancel() } },
        h('div', { className: 'bp-dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'bp-confirm-title', 'aria-describedby': 'bp-confirm-message', ref: dialogRef },
          h('h3', { id: 'bp-confirm-title', className: 'bp-dialog-title' }, title || '确认操作'),
          h('p', { id: 'bp-confirm-message', className: 'bp-dialog-message' }, message),
          h('div', { className: 'bp-dialog-actions' },
            h('button', { type: 'button', className: 'bp-btn', ref: cancelRef, onClick: onCancel }, cancelLabel),
            h('button', { type: 'button', className: 'bp-btn primary' + (tone === 'danger' ? ' bp-danger-solid' : ''), onClick: onConfirm }, confirmLabel),
          ),
        ),
      )
    }

    function useConfirmDialog() {
      const [request, setRequest] = useState(null)
      const confirm = useCallback(options => new Promise(resolve => setRequest({ ...options, resolve })), [])
      const settle = result => {
        if (!request) return
        const current = request
        setRequest(null)
        current.resolve(result)
      }
      const dialog = request
        ? h(ConfirmDialog, {
            title: request.title,
            message: request.message,
            confirmLabel: request.confirmLabel,
            cancelLabel: request.cancelLabel,
            tone: request.tone,
            onConfirm: () => settle(true),
            onCancel: () => settle(false),
          })
        : null
      return { confirm, dialog }
    }

    const TASK_STATUS_FILTERS = [
      ['all', '全部'], ['active', '进行中'], ['needs_info', '需要补充'], ['succeeded', '已完成'], ['failed', '失败'], ['cancelled', '已取消'],
    ]
    const TASK_FILE_ROLE_LABELS = { input: '输入文件', output: '输出文件', file: '文件' }
    const TASK_MODE_LABELS = { local: '本机执行', network: '已转发给已关联节点执行', remote: '本机代远端节点执行' }
    const shortTaskId = id => {
      const value = String(id || '')
      return value.length > 8 ? value.slice(0, 8) : value
    }

    const WORK_MODE_OPTIONS = [
      ['resource', '按资源判断'],
      ['workflow-auto', '自动推断工作流'],
      ['workflow-strict', '严格工作流'],
    ]
    const SCHEDULING_GUIDANCE_OPTIONS = [
      ['declared', '仅声明'],
      ['inferred', '自动推断'],
      ['global', '全局'],
    ]
    const WORKFLOW_ACCESS_SCOPE_OPTIONS = [
      ['public', '公开'],
      ['owner', '本机'],
      ['explicit', '仅工作流指定'],
      ['nodes', '节点指定'],
    ]
    const BLOCK_KIND_OPTIONS = [
      ['nodeId', '节点 ID'],
      ['ip', 'IP 地址'],
    ]
    const workflowAccessScopeLabel = scope => (WORKFLOW_ACCESS_SCOPE_OPTIONS.find(([value]) => value === scope) || [null, '本机'])[1]
    const UUID_LIST_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    const parseAccessNodeIds = value => {
      const seen = new Set()
      const ids = []
      for (const item of String(value || '').split(/[\s,;，、]+/)) {
        const id = item.trim()
        if (!UUID_LIST_PATTERN.test(id) || seen.has(id)) continue
        seen.add(id)
        ids.push(id)
      }
      return ids
    }
    const selectedWorkflowText = selected => {
      const parts = []
      if (selected?.workflowName) parts.push(selected.workflowName)
      if (selected?.revision !== null && selected?.revision !== undefined && selected?.revision !== '') parts.push('修订 ' + selected.revision)
      if (selected?.nodeId) parts.push('执行节点 ' + selected.nodeId)
      return parts.length ? parts.join(' · ') : '—'
    }

    const TASK_TEMPLATE_INPUT_LIMIT = 12
    const TASK_TEMPLATE_PROMPT_LIMIT = 8000
    const TASK_TEMPLATE_LABEL_LIMIT = 80
    const TASK_TEMPLATE_HINT_LIMIT = 200
    const TASK_TEMPLATE_DEFAULT_LIMIT = 500
    const templateTextValue = (value, limit) => String(value ?? '').slice(0, limit)
    const templateEditorDraft = template => ({
      prompt: templateTextValue(template?.prompt, TASK_TEMPLATE_PROMPT_LIMIT),
      inputs: (Array.isArray(template?.inputs) ? template.inputs : []).slice(0, TASK_TEMPLATE_INPUT_LIMIT).map(item => ({
        label: templateTextValue(item?.label, TASK_TEMPLATE_LABEL_LIMIT),
        hint: templateTextValue(item?.hint, TASK_TEMPLATE_HINT_LIMIT),
        defaultValue: templateTextValue(item?.defaultValue, TASK_TEMPLATE_DEFAULT_LIMIT),
        required: item?.required === true,
      })),
    })
    const normalizeTaskPromptTemplate = template => {
      const inputs = []
      const seen = new Set()
      for (const item of templateEditorDraft(template).inputs) {
        const label = item.label.trim()
        if (!label && !item.hint && !item.defaultValue && !item.required) continue
        if (label && seen.has(label)) continue
        if (label) seen.add(label)
        inputs.push({ ...item, label })
      }
      return { prompt: templateTextValue(template?.prompt, TASK_TEMPLATE_PROMPT_LIMIT).trim(), inputs }
    }
    const taskTemplateInputValues = (template, values) => normalizeTaskPromptTemplate(template).inputs.map((input, index) => ({
      label: input.label,
      required: input.required,
      value: String(values?.[index] ?? '').trim() || input.defaultValue.trim(),
    }))
    const composeTaskTemplateText = (template, values) => {
      if (!template || typeof template !== 'object') return ''
      const blocks = []
      const lines = taskTemplateInputValues(template, values).filter(item => item.value).map(item => '- ' + item.label + '：' + item.value)
      if (lines.length) blocks.push('任务输入：\n' + lines.join('\n'))
      const prompt = String(template?.prompt ?? '').trim()
      if (prompt) blocks.push('任务提示词：\n' + prompt)
      return blocks.join('\n\n')
    }
    const missingTaskTemplateInput = (template, values) => {
      if (!template || typeof template !== 'object') return ''
      const items = taskTemplateInputValues(template, values)
      const index = items.findIndex(item => item.required && !item.value)
      if (index < 0) return ''
      return items[index].label || '第 ' + (index + 1) + ' 项'
    }
    const composeTaskDescription = (template, values, supplement) => {
      const note = String(supplement ?? '').trim()
      if (!template || typeof template !== 'object') return note
      return composeTaskTemplateText(template, values) + (note ? '\n\n补充说明：\n' + note : '')
    }
    const TASK_DESCRIPTION_LIMIT = 20000
    const taskDescriptionLengthError = text => {
      const length = String(text ?? '').length
      if (length <= TASK_DESCRIPTION_LIMIT) return ''
      return '最终任务描述 ' + length + ' 字，超过 ' + TASK_DESCRIPTION_LIMIT + ' 字上限，提交会被截断，请精简描述。'
    }
    const taskCatalogKey = (nodeId, workflowName) => String(nodeId || '') + '/' + String(workflowName || '')

    function TaskTemplateFields({ template, values, onChangeValue }) {
      const rows = normalizeTaskPromptTemplate(template).inputs.map((input, index) => ({
        input,
        index,
        meta: [input.hint, input.required ? '必填项' : '可留空', input.defaultValue ? '默认：' + input.defaultValue : ''].filter(Boolean).join(' · '),
      }))
      const prompt = String(template?.prompt ?? '').trim()
      return h('div', { className: 'bp-subcard' },
        h('div', { className: 'bp-row bp-row-between' },
          h('strong', { style: { fontSize: '13px' } }, '任务提示词模板'),
          h('span', { className: 'bp-hint' }, '未填写用默认值'),
        ),
        prompt ? h('div', { className: 'bp-setting-detail', style: { marginTop: '8px' } }, prompt) : null,
        rows.map(({ input, index, meta }) => h('div', { key: 'bp-template-input-' + index, className: 'bp-setting' },
          h('div', { className: 'bp-setting-line' },
            h('span', { className: 'bp-setting-title' }, input.label || '输入 ' + (index + 1)),
            h('div', { className: 'bp-setting-control' }, h(TextInput, {
              value: values?.[index] ?? '',
              placeholder: input.defaultValue || '可留空',
              onChange: value => onChangeValue(index, value),
            })),
          ),
          meta ? h('span', { className: 'bp-setting-hint', title: meta }, meta) : null,
        )),
      )
    }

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

    function taskTypeBadge(task) {
      return h(Badge, { tone: 'ok' }, task.typeLabel || task.type || '任务')
    }
    function taskStatusBadge(task) {
      const tone = ['ok', 'bad', 'warn', 'info'].includes(task.statusTone) ? task.statusTone : ''
      return h(Badge, { tone }, task.statusLabel || task.status || '未知状态')
    }
    function taskWorkflowBadge(task) {
      if (task.workflowMatched === true) {
        const name = String(task.matchedWorkflowName || '').trim()
        return h('span', { className: 'bp-badge info', title: name ? '匹配工作流：' + name : '本机已找到与任务目标匹配的已发布可用工作流' }, '工作流匹配')
      }
      if (task.workflowMatched === false) return h('span', { className: 'bp-badge', title: '本机未找到与任务目标匹配的已发布可用工作流' }, '未匹配工作流')
      return null
    }
    function taskErrorText(error) {
      const code = error?.code || ''
      const message = error?.message || ''
      return code && message ? code + '：' + message : (message || code || '执行失败')
    }
    function taskFileHref(taskId, key) {
      return '/api/' + ENDPOINT + '/file?taskId=' + encodeURIComponent(taskId) + '&key=' + encodeURIComponent(key)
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
    const buildSecretPayload = secrets => {
      const payload = {}
      for (const [resourceId, value] of Object.entries(secrets || {})) {
        const trimmed = (value || '').trim()
        if (trimmed) payload[resourceId] = trimmed
      }
      return payload
    }
    const WRITE_CONFIRM_WARNING = '本次自检包含可真实验证的写入能力。自检会真实执行这些已声明的写入能力：在工作区中修改文件、执行本地提交或 SVN 提交；' +
      '这可能产生不可回滚的提交与变更，SVN 提交会进入仓库历史，即使删除内容历史记录仍会保留。' +
      '自检完成后会尽力回滚/清理；无法回滚时会报告发生了什么和残留位置，需要手动处理。确定继续吗？'
    const COMPOSE_INPUT_LIMIT = 20000
    const MODEL_MODE_OPTIONS = [['inherit', '继承当前默认'], ['fixed', '手动指定']]
    const AUTH_METHOD_OPTIONS = [['none', '无需登录'], ['token', '访问令牌'], ['basic', '用户名与口令']]
    const CREATE_MODE_OPTIONS = [['manual', '手动填写'], ['ai', 'AI 生成草稿']]
    const WORK_MODE_DETAIL = '按资源判断：依据本机环境、资源与已发布工作流做适配推断；匹配到工作流时只记录提示，不绑定流程。\n自动推断工作流：从调用方获准且匹配的已发布工作流中选择并绑定；匹配不到则广播。\n严格工作流：不本机执行无名称任务；目标是本机时失败，否则广播。'
    const SCHEDULING_DETAIL = '调度许可只改变 worker 提示，不改变访问权限。\n仅声明：只使用任务随附或工作流声明的资源和系统公开运行资源，不搜索其他 session 或项目。\n自动推断：默认关注当前任务，必要时可自行判断其他资源。\n全局：不追加该段提示，不扩大权限。'
    const MODEL_SOURCE_DETAIL = '继承当前默认：使用 DSH 的默认模型。\n手动指定：固定使用所选 Provider、模型与推理强度。'
    const ACCESS_SCOPE_DETAIL = '公开：任意源节点（可经转发）可调用。\n本机：仅本节点可调用。\n仅工作流指定：任务明确指定调用时可用。\n节点指定：仅名单内节点可调用。\n范围修改随下一次发布生效。\n节点名单每行一个 UUID，也可用逗号分隔；自动忽略无效项并去重。'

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

    function TaskDetail({ task, onBack, refreshError, onCopy }) {
      const result = task.result || {}
      const info = [
        ['任务类型', task.typeLabel || task.type],
        ['入口来源', task.sourceLabel || '—'],
        task.origin === 'remote' ? ['来源节点', task.sourceNodeId || '—'] : null,
        ['执行位置', task.executionLabel || TASK_MODE_LABELS[task.mode] || task.mode || '—'],
        typeof task.selfChecked === 'boolean' ? ['自检状态', task.selfChecked ? '已完成自检' : '未完成自检'] : null,
        task.workflowMatched === true ? ['工作流匹配', task.matchedWorkflowName ? '已匹配工作流：' + task.matchedWorkflowName : '已匹配已发布工作流'] : task.workflowMatched === false ? ['工作流匹配', '未匹配工作流'] : null,
        task.targetNodeId ? ['目标节点', task.targetNodeId] : null,
        task.requestedWorkflowName ? ['要求的工作流', task.requestedWorkflowName] : null,
        task.selectedWorkflow ? ['绑定的工作流', selectedWorkflowText(task.selectedWorkflow)] : null,
      ].filter(Boolean)
      return h('div', null,
        refreshError ? h('div', { className: 'bp-banner err', style: { marginBottom: '10px' } }, '刷新任务失败：' + refreshError) : null,
        h('div', { className: 'bp-task-detail' },
          h('div', { className: 'bp-task-detail-head' },
            h('button', { type: 'button', className: 'bp-btn bp-task-back', onClick: onBack }, '← 返回列表'),
            h('div', { className: 'bp-row' }, taskTypeBadge(task), task.origin === 'remote' ? h(Badge, { tone: 'info' }, task.originLabel || '接收的远端任务') : null, taskWorkflowBadge(task), taskStatusBadge(task)),
            h('h2', { className: 'bp-task-detail-title' }, task.title || task.id),
            h('div', { className: 'bp-task-id-row' },
              h('span', { className: 'bp-mono bp-hint', title: task.id }, '任务号 ' + shortTaskId(task.id) + '…'),
              task.id ? h('button', { type: 'button', className: 'bp-btn sm ghost', onClick: () => onCopy?.(task.id) }, '复制任务号') : null,
            ),
            (task.subtitle || task.sourceLabel) ? h('div', { className: 'bp-hint' }, [task.subtitle, task.sourceLabel].filter(Boolean).join(' · ')) : null,
            h('div', { className: 'bp-task-meta' },
              h('span', null, '创建 ' + fmtTime(task.createdAt)),
              h('span', null, '更新 ' + fmtTime(task.updatedAt)),
              task.finishedAt ? h('span', null, '结束 ' + fmtTime(task.finishedAt)) : null,
            ),
          ),
          task.error ? h('div', { className: 'bp-banner err', style: { marginTop: '12px', marginBottom: 0 } }, taskErrorText(task.error)) : null,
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
      const [composerOpen, setComposerOpen] = useState(false)
      const [newTitle, setNewTitle] = useState('')
      const [newDescription, setNewDescription] = useState('')
      const [newTargetNodeId, setNewTargetNodeId] = useState('')
      const [newWorkflowName, setNewWorkflowName] = useState('')
      const [catalog, setCatalog] = useState([])
      const [catalogLocalNodeId, setCatalogLocalNodeId] = useState('')
      const [templateValues, setTemplateValues] = useState([])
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
      const autoOpened = useRef(false)
      const catalogRequested = useRef(false)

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

      const filtered = Boolean(query.trim() || status !== 'all')
      useEffect(() => {
        if (autoOpened.current || !loaded) return
        autoOpened.current = true
        if (tasks.length === 0 && !filtered && !selectedId) setComposerOpen(true)
      }, [loaded])

      const loadCatalog = async () => {
        try {
          const result = await rpc('workflow.catalog')
          setCatalog(Array.isArray(result?.workflows) ? result.workflows : [])
          setCatalogLocalNodeId(result?.localNodeId || '')
        } catch (error) { setError('读取已知任务流失败：' + error.message) }
      }
      useEffect(() => {
        if (!composerOpen || catalogRequested.current) return
        catalogRequested.current = true
        loadCatalog()
      }, [composerOpen])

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
        if (submitting || !newTitle.trim()) return
        if (missingTemplateInput) { setError('必填输入「' + missingTemplateInput + '」还没有值。'); return }
        if (descriptionError) { setError(descriptionError); return }
        if (!composedDescription.trim()) { setError('请填写任务描述。'); return }
        setError(''); setSubmitting(true)
        try {
          const payload = { title: newTitle.trim(), description: composedDescription }
          const targetNodeId = newTargetNodeId.trim()
          const workflowName = newWorkflowName.trim()
          if (targetNodeId) payload.targetNodeId = targetNodeId
          if (workflowName) payload.workflowName = workflowName
          const created = await rpc('node.task.submit', payload)
          setNewTitle(''); setNewDescription(''); setNewTargetNodeId(''); setNewWorkflowName(''); setTemplateValues([]); setComposerOpen(false)
          setQuery(''); setAppliedQuery(''); setStatus('all')
          setSelectedId(created.taskId); setSelected(null); setDetailLoading(true); setDetailError('')
          setReloadTick(current => current + 1)
          notify?.('任务已提交：' + created.taskId + '。')
        } catch (error) { setError(error.message) } finally { setSubmitting(false) }
      }
      const copyTaskId = async text => {
        try {
          if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('无法复制，请手动选择任务号。')
          await navigator.clipboard.writeText(text)
          notify?.('完整任务号已复制。')
        } catch (error) { setError(error.message) }
      }
      const totalAll = counts?.total ?? total
      const resultLabel = filtered ? '筛选出 ' + total + ' 项 / 全部 ' + totalAll + ' 项' : '共 ' + total + ' 项'
      const isLocalCatalogNode = item => item?.local === true || (Boolean(catalogLocalNodeId) && item?.nodeId === catalogLocalNodeId)
      const catalogStateLabel = item => isLocalCatalogNode(item) ? '本机' : item?.online === true ? '在线' : '离线'
      const manualTarget = newTargetNodeId.trim()
      const manualWorkflow = newWorkflowName.trim()
      const selectedCatalog = manualTarget && manualWorkflow
        ? catalog.find(item => item?.nodeId === manualTarget && item?.workflowName === manualWorkflow) || null
        : null
      const selectedCatalogKey = selectedCatalog ? taskCatalogKey(selectedCatalog.nodeId, selectedCatalog.workflowName) : ''
      const selectedTemplate = selectedCatalog?.taskPromptTemplate && typeof selectedCatalog.taskPromptTemplate === 'object' ? selectedCatalog.taskPromptTemplate : null
      const composedDescription = composeTaskDescription(selectedTemplate, templateValues, newDescription)
      const missingTemplateInput = missingTaskTemplateInput(selectedTemplate, templateValues)
      const descriptionError = taskDescriptionLengthError(composedDescription)
      const canSubmitTask = !submitting && Boolean(newTitle.trim()) && Boolean(composedDescription.trim()) && !missingTemplateInput && !descriptionError
      const chooseCatalog = key => {
        setTemplateValues([])
        const item = catalog.find(entry => taskCatalogKey(entry.nodeId, entry.workflowName) === key)
        setNewTargetNodeId(item?.nodeId || '')
        setNewWorkflowName(item?.workflowName || '')
      }
      const setTemplateValue = (index, value) => setTemplateValues(current => { const next = [...current]; next[index] = value; return next })
      useEffect(() => { setTemplateValues(current => current.length ? [] : current) }, [selectedCatalogKey])
      const catalogGroups = []
      for (const item of catalog) {
        const nodeId = String(item?.nodeId || '')
        const group = catalogGroups.find(entry => entry.nodeId === nodeId)
        if (group) { group.items.push(item); continue }
        catalogGroups.push({ nodeId, label: String(item?.nodeName || nodeId || '未命名节点'), state: catalogStateLabel(item), items: [item] })
      }
      const catalogInfo = selectedCatalog ? [
        ['节点', selectedCatalog.nodeName || '未命名节点'],
        ['节点 ID', selectedCatalog.nodeId || '—'],
        ['连接状态', catalogStateLabel(selectedCatalog)],
        ['工作流', (selectedCatalog.workflowName || '未命名工作流') + ' · 修订 ' + (selectedCatalog.revision ?? '—')],
        ['自检', selectedCatalog.selfChecked === true ? '已完成自检' : '未自检'],
        selectedCatalog.lastConnectedAt ? ['最近连接', fmtTime(selectedCatalog.lastConnectedAt)] : null,
        selectedCatalog.description ? ['说明', selectedCatalog.description] : null,
      ].filter(Boolean) : []
      const composer = h(SectionCard, {
        title: '提交新任务',
        className: 'bp-composer',
        actions: h('button', { type: 'button', className: 'bp-btn sm', onClick: loadCatalog }, '刷新任务流'),
      },
        h(Field, { label: '任务名称' }, h(TextInput, { value: newTitle, onChange: setNewTitle, placeholder: '例如：检查风控前端 bug' })),
        h(Field, { label: '已知任务流', hint: '选择后自动填入目标与工作流。' }, h('select', {
          className: 'bp-select', value: selectedCatalogKey, 'aria-label': '从已知任务流选择', onChange: e => chooseCatalog(e.target.value),
        },
          h('option', { value: '' }, '不指定（自动判断）'),
          catalogGroups.map(group => h('optgroup', { key: group.nodeId, label: group.label + ' · ' + group.state },
            group.items.map(item => h('option', {
              key: taskCatalogKey(item.nodeId, item.workflowName),
              value: taskCatalogKey(item.nodeId, item.workflowName),
            }, String(item.workflowName || '未命名工作流') + ' · 修订 ' + (item.revision ?? '—') + ' · ' + catalogStateLabel(item)))),
          )),
        ),
        catalogInfo.length ? h('div', { className: 'bp-subcard' },
          h('dl', { className: 'bp-kv' }, catalogInfo.flatMap(([label, value], index) => [
            h('dt', { key: 'catalog-dt-' + index }, label),
            h('dd', { key: 'catalog-dd-' + index }, value),
          ])),
        ) : null,
        selectedTemplate ? h(TaskTemplateFields, { template: selectedTemplate, values: templateValues, onChangeValue: setTemplateValue }) : null,
        h(Field, { label: '任务描述', hint: selectedTemplate ? '可留空，由模板项组成。' : '说明目标、背景和验收标准。' }, h(TextArea, { value: newDescription, rows: 4, placeholder: selectedTemplate ? '补充说明（可留空）' : '写下要完成的事情', onChange: setNewDescription })),
        descriptionError ? h('div', { className: 'bp-banner err inline' }, descriptionError) : null,
        h(Field, { label: '目标节点', hint: '留空自动判断；填写仅该节点接取。' }, h(TextInput, { value: newTargetNodeId, onChange: setNewTargetNodeId, placeholder: '节点 UUID' })),
        h(Field, { label: '工作流名称', hint: '留空自动匹配；填写仅同名工作流。' }, h(TextInput, { value: newWorkflowName, onChange: setNewWorkflowName, placeholder: '已发布工作流名' })),
        h('div', { className: 'bp-actions bp-actions-right' },
          h('button', { type: 'button', className: 'bp-btn primary', disabled: !canSubmitTask, onClick: submitTask }, submitting ? '正在提交…' : '提交任务'),
          h('button', { type: 'button', className: 'bp-btn ghost', disabled: submitting, onClick: () => setComposerOpen(false) }, '取消'),
        ),
      )
      return h('div', { className: 'bp-task-center' },
        h(PageHeader, { title: '任务', subtitle: '提交任务只需名称和描述。' },
          h('button', { type: 'button', className: 'bp-btn', disabled: refreshing, onClick: refreshNow }, refreshing ? '刷新中…' : '刷新'),
          h('button', { type: 'button', className: 'bp-btn primary', 'aria-expanded': composerOpen, onClick: () => setComposerOpen(open => !open) }, composerOpen ? '收起提交' : '＋ 提交任务'),
        ),
        composerOpen ? composer : null,
        h('div', { className: 'bp-filter-tabs', role: 'group', 'aria-label': '按状态筛选任务' },
          TASK_STATUS_FILTERS.map(([value, label]) => {
            const count = counts?.byStatus?.[value]
            return h('button', {
              key: value, type: 'button', className: 'bp-filter-tab ' + (status === value ? 'on' : ''),
              'aria-pressed': status === value,
              onClick: () => setStatus(value),
            }, label, count === undefined || count === null ? null : h('span', { className: 'bp-filter-count' }, String(count)))
          }),
        ),
        h('div', { className: 'bp-task-controls' },
          h('div', { className: 'bp-task-search' },
            h('label', { className: 'bp-sr-only', htmlFor: 'bp-task-search' }, '搜索任务'),
            h('input', { id: 'bp-task-search', className: 'bp-input', type: 'search', placeholder: '搜索任务号、标题或描述', value: query, onChange: e => setQuery(e.target.value) }),
          ),
          h('span', { className: 'bp-hint bp-task-result' }, resultLabel),
        ),
        listError ? h('div', { className: 'bp-banner err' }, tasks.length ? '刷新失败：' + listError + '，显示上次结果。' : '读取失败：' + listError) : null,
        h('div', { className: 'bp-task-workspace' + (selectedId ? ' has-detail' : '') },
          h('div', { className: 'bp-task-list-pane' },
            !loaded
              ? h('div', { className: 'bp-card bp-empty' }, '正在读取任务…')
              : tasks.length === 0
              ? h('div', { className: 'bp-card bp-empty' }, filtered ? '没有匹配的任务。' : '还没有任务，点击提交。')
              : tasks.map(task => h('button', {
                  key: task.id, type: 'button', className: 'bp-task-card' + (task.id === selectedId ? ' on' : ''),
                  'aria-pressed': task.id === selectedId,
                  onClick: () => { setSelectedId(task.id); setSelected(null); setDetailLoading(true); setDetailError('') },
                },
                h('div', { className: 'bp-task-card-top' }, taskTypeBadge(task), task.origin === 'remote' ? h(Badge, { tone: 'info' }, task.originLabel || '接收的远端任务') : null, taskWorkflowBadge(task), taskStatusBadge(task)),
                h('div', { className: 'bp-task-title' }, task.title || task.id),
                task.summary ? h('div', { className: 'bp-task-summary' }, task.summary) : null,
                h('div', { className: 'bp-task-card-meta' }, [task.sourceLabel, fmtTime(task.updatedAt), task.fileCount ? '文件 ' + task.fileCount : '', typeof task.selfChecked === 'boolean' ? (task.selfChecked ? '已完成自检' : '未自检') : ''].filter(Boolean).join(' · ')),
              )),
          ),
          h('div', { className: 'bp-task-detail-pane', 'aria-live': 'polite' },
            !selectedId
              ? h('div', { className: 'bp-card bp-task-placeholder' }, h('h3', { style: { margin: '0 0 6px' } }, '选择一个任务'), h('p', { className: 'bp-hint', style: { margin: 0 } }, '查看结果、信息与文件。'))
              : selected
              ? h(TaskDetail, { task: selected, onBack: clearSelected, refreshError: detailError, onCopy: copyTaskId })
              : detailLoading
              ? h('div', { className: 'bp-card bp-empty' }, '正在读取任务详情…')
              : h('div', { className: 'bp-task-detail' },
                  h('button', { type: 'button', className: 'bp-btn', onClick: clearSelected }, '← 返回列表'),
                  h('div', { className: 'bp-banner err', style: { marginTop: '12px' } }, detailError || '任务不存在或已被清理。'),
                ),
          ),
        ),
      )
    }



    function NodeConfigurationPanel({ notify, setError }) {
      const [view, setView] = useState(null)
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [checkInfo, setCheckInfo] = useState(null)
      const [secrets, setSecrets] = useState({})
      const [token, setToken] = useState('')
      const [peers, setPeers] = useState([])
      const [peerDraft, setPeerDraft] = useState({ baseUrl: '', linkToken: '' })
      const [peerBusy, setPeerBusy] = useState(false)
      const [discoverBusyNodeId, setDiscoverBusyNodeId] = useState('')
      const [blocks, setBlocks] = useState([])
      const [blockDraft, setBlockDraft] = useState({ kind: 'nodeId', value: '' })
      const [blockBusy, setBlockBusy] = useState(false)
      const [linkToken, setLinkToken] = useState('')
      const [section, setSection] = useState('overview')
      const [expandedResources, setExpandedResources] = useState({})
      const { confirm, dialog } = useConfirmDialog()
      const load = useCallback(async () => {
        try {
          const [next, peerResult, blockResult] = await Promise.all([rpc('nodeConfiguration.get'), rpc('nodePeers.list'), rpc('nodeBlocks.list')])
          const desired = clone(next.desired)
          setView(next); setDraft(desired)
          setCheckInfo(next.check ? { key: JSON.stringify(desired), check: next.check } : null)
          setToken('')
          setSecrets({})
          setPeers(Array.isArray(peerResult?.peers) ? peerResult.peers : [])
          setBlocks(Array.isArray(blockResult?.blocks) ? blockResult.blocks : [])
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
      const hasPendingSecrets = Object.values(secrets).some(value => (value || '').trim())
      const unsaved = dirty || hasPendingSecrets
      const status = view.status || {}
      const statusTone = status.state === 'ready' ? 'ok' : status.state === 'degraded' ? 'warn' : status.state === 'unchecked' ? 'info' : 'bad'
      const models = Array.isArray(view.modelCatalog?.models) ? view.modelCatalog.models : []
      const providers = [...new Set(models.map(item => item.provider))]
      const fixedModels = models.filter(item => item.provider === draft.model.provider)
      const linkUrls = [...new Set([...(view?.listener?.urls || []), view?.listener?.localUrl].filter(Boolean))]
      const appliedCurrent = view.applied?.revision !== undefined && view.applied?.revision === view.desired?.revision
      const writeConfirmOptions = { title: '确认真实写入验证', message: WRITE_CONFIRM_WARNING, confirmLabel: '确认并继续', tone: 'danger' }
      const applyView = (next, message) => {
        const desired = clone(next.desired)
        setView(next); setDraft(desired)
        setCheckInfo(next.check ? { key: JSON.stringify(desired), check: next.check } : null)
        setSecrets({})
        if (message) notify(message)
      }
      const syncFromView = next => {
        const desired = clone(next.desired)
        setView(next); setDraft(desired)
        setCheckInfo(next.check ? { key: JSON.stringify(desired), check: next.check } : null)
      }
      const authSecretState = (draft, resourceId) => {
        const resource = draft.resources.find(item => item.id === resourceId)
        if (!resource || resource.auth.method === 'none') return { saved: false, needsInput: false }
        const persistedResource = view.desired?.resources?.find(item => item.id === resourceId)
        const configured = view.resourceSecrets?.[resourceId]?.configured === true
        const saved = Boolean(persistedResource) && configured && persistedResource.auth?.method === resource.auth.method
        return { saved, needsInput: !saved }
      }
      const checkNow = async () => {
        if (unsaved) return
        const snapshot = clone(draft)
        const needsWriteConfirm = resourcesNeedWriteConfirm(snapshot.resources)
        if (needsWriteConfirm && !(await confirm(writeConfirmOptions))) return
        setError(''); setBusy(true)
        try {
          const check = await rpc('nodeConfiguration.check', needsWriteConfirm ? { confirmWriteActions: true } : {})
          setCheckInfo({ key: JSON.stringify(snapshot), check })
          notify(check.ok ? '自检通过。' : '自检完成，存在提示，可查看结果。')
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const confirmApply = async () => {
        if (unsaved) {
          const missing = draft.resources.find(resource => authSecretState(draft, resource.id).needsInput && !(secrets[resource.id] || '').trim())
          if (missing) {
            setExpandedResources(current => current[missing.id] === true ? current : { ...current, [missing.id]: true })
            setError('请填写「' + (missing.name || '未命名资源') + '」的登录凭据，随保存一并写入。')
            return
          }
        }
        setError(''); setBusy(true)
        try {
          const savePayload = { config: draft, expectedRevision: draft.revision, resourceSecrets: buildSecretPayload(secrets) }
          const result = await rpc('nodeConfiguration.confirm', savePayload)
          applyView(result, '节点配置已保存并生效。')
        } catch (error) {
          setError(error.message)
          if (error.code === 'NODE_APPLY_FAILED') {
            try { syncFromView(await rpc('nodeConfiguration.get')) } catch {}
          }
        } finally { setBusy(false) }
      }
      const toggleGrant = (resource, action, enabled) => change(next => {
        const target = next.resources.find(item => item.id === resource.id)
        if (!target) return
        target.ceiling = enabled
          ? [...target.ceiling.filter(item => item.action !== action), { action, scope: {} }]
          : target.ceiling.filter(item => item.action !== action)
      })
      const checkForResource = async id => {
        if (busy) return
        const appliedResource = (view.applied?.resources || []).find(item => item.id === id)
        const needsWriteConfirm = resourceNeedsWriteConfirm(appliedResource)
        if (needsWriteConfirm && !(await confirm(writeConfirmOptions))) return
        setError(''); setBusy(true)
        try {
          const check = await rpc('nodeConfiguration.resource.check', needsWriteConfirm ? { resourceId: id, confirmWriteActions: true } : { resourceId: id })
          setView(current => {
            if (!current) return current
            const appliedRevision = current.applied?.revision
            const base = current.appliedCheck?.revision === appliedRevision
              ? current.appliedCheck
              : { revision: appliedRevision, items: [], model: {}, resources: {} }
            return { ...current, appliedCheck: { ...base, resources: { ...(base.resources || {}), [id]: check } } }
          })
          notify('资源检查已更新。')
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const revealAccessToken = async () => {
        if (busy) return
        if (token) { setToken(''); return }
        setError(''); setBusy(true)
        try { const result = await rpc('nodeConfiguration.revealToken'); setToken(result.token || '') }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const rotate = async () => {
        if (busy) return
        setError(''); setBusy(true)
        try { const result = await rpc('nodeConfiguration.rotateToken'); setToken(result.token); notify('访问口令已轮换，此处将一直显示到手动隐藏或重新读取。') }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const copyToClipboard = async (text, message) => {
        if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) throw new Error('无法复制，请手动选择内容。')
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
        try { const result = await rpc('nodeLink.rotate'); setLinkToken(result.token); notify('互联口令已轮换，关联不受影响。') }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const copyConnection = async () => {
        setError('')
        if (!linkUrls.length) { setError('监听未运行，暂无可用地址。'); return }
        try {
          const result = linkToken ? { token: linkToken } : await rpc('nodeLink.reveal')
          if (!result?.token) throw new Error('尚未生成互联口令。')
          setLinkToken(result.token)
          await copyToClipboard(linkUrls[0] + '\n互联口令：' + result.token, '节点接入信息已复制。')
        } catch (error) { setError(error.message) }
      }
      const addPeer = async () => {
        if (peerBusy) return
        setError('')
        if (!peerDraft.baseUrl.trim() || !peerDraft.linkToken.trim()) { setError('请填写地址和互联口令。'); return }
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
      const refreshPeerDiscovery = async peer => {
        if (peerBusy || discoverBusyNodeId) return
        setError(''); setDiscoverBusyNodeId(peer.nodeId)
        try {
          const result = await rpc('nodePeers.discover', { nodeId: peer.nodeId })
          if (result?.peer) setPeers(current => current.map(item => item.nodeId === peer.nodeId ? { ...item, ...result.peer } : item))
          notify('已刷新节点信息与工作流。')
        } catch (error) { setError('刷新节点信息失败：' + error.message) }
        finally { setDiscoverBusyNodeId('') }
      }
      const removePeer = async peer => {
        if (peerBusy) return
        const confirmed = await confirm({
          title: '移除关联节点',
          message: '移除该节点关联？凭据将一并清除。',
          confirmLabel: '移除关联',
          tone: 'danger',
        })
        if (!confirmed) return
        setError(''); setPeerBusy(true)
        try { await rpc('nodePeers.remove', { nodeId: peer.nodeId }); await load(); notify('节点关联已移除。') }
        catch (error) { setError(error.message) } finally { setPeerBusy(false) }
      }
      const addBlock = async () => {
        if (blockBusy) return
        const value = blockDraft.value.trim()
        if (!value) return
        setError(''); setBlockBusy(true)
        try {
          const result = await rpc('nodeBlocks.add', { kind: blockDraft.kind, value })
          setBlocks(Array.isArray(result?.blocks) ? result.blocks : [])
          setBlockDraft(current => ({ ...current, value: '' }))
          notify('已添加屏蔽。')
        } catch (error) { setError('添加屏蔽失败：' + error.message) }
        finally { setBlockBusy(false) }
      }
      const removeBlock = async block => {
        if (blockBusy) return
        const confirmed = await confirm({
          title: '移除入站屏蔽',
          message: '移除该屏蔽？对应来源将恢复访问本节点。',
          confirmLabel: '移除屏蔽',
          tone: 'danger',
        })
        if (!confirmed) return
        setError(''); setBlockBusy(true)
        try {
          const result = await rpc('nodeBlocks.remove', { kind: block.kind, value: block.value })
          setBlocks(Array.isArray(result?.blocks) ? result.blocks : [])
          notify('已移除屏蔽。')
        } catch (error) { setError('移除屏蔽失败：' + error.message) }
        finally { setBlockBusy(false) }
      }
      const addResource = () => {
        const id = 'resource-' + Date.now().toString(36)
        change(next => { next.resources.push({ id, name: '新资源', kind: 'local', locator: '', auth: { method: 'none', username: '' }, ceiling: [] }) })
        setExpandedResources(current => ({ ...current, [id]: true }))
      }
      const removeResource = id => {
        change(next => { next.resources = next.resources.filter(item => item.id !== id) })
        setExpandedResources(current => { const next = { ...current }; delete next[id]; return next })
        setSecrets(current => { const next = { ...current }; delete next[id]; return next })
      }
      const toggleResourceExpanded = id => setExpandedResources(current => ({ ...current, [id]: !current[id] }))
      const draftKey = JSON.stringify(draft)
      const checkFresh = checkInfo !== null && checkInfo.key === draftKey
      const checkBadge = checkFresh && !unsaved ? (checkInfo.check?.ok === true
        ? h(Badge, { tone: 'ok' }, '自检通过')
        : h(Badge, { tone: 'bad' }, '自检未通过'))
        : checkInfo || unsaved ? h(Badge, { tone: 'bad' }, '设置已变更，需保存后重新自检')
        : h(Badge, { tone: 'info' }, '尚未自检')
      const stageBadge = unsaved ? '待保存' : appliedCurrent ? '已生效' : '待生效'
      const stageTone = unsaved || !appliedCurrent ? 'warn' : 'ok'
      const stageLabel = unsaved ? '有未保存的修改' : appliedCurrent ? '当前配置已生效。' : '上次保存未能生效，可重试。'
      const stageHint = unsaved ? '点击「保存并生效」后立即生效；自检只是可选提示。'
        : appliedCurrent ? '自检只是提示，不影响生效与接任务。'
        : '再次点击「保存并生效」即可重试；自检只是可选提示。'
      const lifecycleActions = [
        h('button', { key: 'confirm', type: 'button', className: 'bp-btn primary', disabled: busy || (!unsaved && appliedCurrent), onClick: confirmApply }, busy ? '正在保存…' : '保存并生效'),
        h('button', { key: 'check', type: 'button', className: 'bp-btn', disabled: busy || unsaved, title: '保存后可自检；自检只是提示。', onClick: checkNow }, busy ? '正在检查…' : '自检'),
      ]
      const lifecycle = h('div', { className: 'bp-lifecycle', role: 'status' },
        h('div', { className: 'bp-lifecycle-info' },
          h(Badge, { tone: stageTone }, stageBadge),
          checkBadge,
          h('div', null,
            h('div', { className: 'bp-lifecycle-text' }, stageLabel),
            h('span', { className: 'bp-lifecycle-hint', title: stageHint }, stageHint),
          ),
        ),
        h('div', { className: 'bp-lifecycle-actions' }, lifecycleActions),
      )
      const overviewSection = h('div', { className: 'bp-stack' },
        h(SectionCard, { title: '运行状态', description: status.message || '' },
          h('div', { className: 'bp-row' },
            h(Badge, { tone: statusTone }, status.state === 'ready' ? '生效配置自检通过' : status.state === 'degraded' ? '生效配置自检有提示' : status.state === 'unchecked' ? '生效配置尚未自检' : '监听未运行'),
            h('span', { className: 'bp-hint' }, '生效修订 ' + (view.applied?.revision ?? 0) + (view.appliedAt ? ' · ' + fmtTime(view.appliedAt) : '')),
          ),
          h('dl', { className: 'bp-kv', style: { marginTop: '12px' } },
            h('dt', null, '节点 ID'), h('dd', { className: 'bp-mono' }, view.nodeId || '—'),
            h('dt', null, '机器名'), h('dd', null, view.observed?.hostname || '—'),
            h('dt', null, '系统'), h('dd', null, (view.observed?.platform || '—') + ' ' + (view.observed?.release || '')),
            h('dt', null, '本机地址'), h('dd', null, (view.observed?.addresses || []).join('、') || '无局域网地址'),
            h('dt', null, '生效版本'), h('dd', null, '修订 ' + (view.applied?.revision ?? 0) + (view.appliedAt ? ' · ' + fmtTime(view.appliedAt) : '')),
            h('dt', null, '监听服务'), h('dd', null, view.listener ? (view.listener.running ? '正在监听 ' + view.applied.host + ':' + view.applied.port : (view.listener.error || '监听未启动')) : '由 DSH 启动时检查'),
          ),
        ),
        h(SectionCard, { title: '最近自检', description: '检查目录、资源与模型，结果仅提示。' },
          checkInfo?.check ? h('div', null,
            (checkInfo.check.items || []).length === 0 ? h('p', { className: 'bp-hint', style: { margin: 0 } }, '没有发现问题。') : (checkInfo.check.items || []).map((item, index) => h('div', { key: index, className: 'bp-row', style: { alignItems: 'flex-start', marginTop: '6px' } },
              h(Badge, { tone: item.blocking ? 'bad' : item.severity === 'info' ? 'info' : 'warn' }, item.code),
              h('span', { style: { fontSize: '13px' } }, item.message),
            )),
            h('p', { className: 'bp-hint' }, '检查时间 ' + fmtTime(checkInfo.check.checkedAt) + (checkFresh && !unsaved ? '' : '；此后设置已变更，需要重新自检。')),
            h('p', { className: 'bp-hint' }, '自检是可选操作，结果只是提示，不影响生效配置或接收任务。'),
          ) : h('p', { className: 'bp-hint', style: { margin: 0 } }, '尚未自检。自检是可选操作，结果只作为提示。'),
        ),
      )
      const connectionSection = h('div', { className: 'bp-stack' },
        token ? h('div', { className: 'bp-banner ok', style: { marginBottom: 0 } },
          h('strong', null, '访问口令：'),
          h('div', { className: 'bp-mono', style: { wordBreak: 'break-all', marginTop: '6px' } }, token),
          h('div', { className: 'bp-row', style: { marginTop: '8px' } },
            h('button', { type: 'button', className: 'bp-btn sm', onClick: () => copyToClipboard(token, '访问口令已复制。').catch(error => setError(error.message)) }, '复制口令'),
          ),
        ) : null,
        h(SectionCard, { title: '节点互联' },
          h('div', { className: 'bp-setting' },
            h('div', { className: 'bp-setting-line' },
              h('span', { className: 'bp-setting-title' }, '可访问地址'),
              h('div', { className: 'bp-setting-control bp-setting-control-stack' },
                linkUrls.length
                  ? linkUrls.map(url => h('div', { key: url, className: 'bp-row', style: { justifyContent: 'flex-end', width: '100%' } },
                      h('span', { className: 'bp-mono', style: { flex: '1 1 220px', wordBreak: 'break-all' } }, url),
                      h('button', { type: 'button', className: 'bp-btn sm', onClick: () => copyToClipboard(url, '节点地址已复制。').catch(error => setError(error.message)) }, '复制地址'),
                    ))
                  : h('span', { className: 'bp-hint', style: { margin: 0 } }, '监听未运行，保存后显示。'),
              ),
            ),
          ),
          h('div', { className: 'bp-setting' },
            h('div', { className: 'bp-setting-line' },
              h('span', { className: 'bp-setting-title' }, '互联口令'),
              h('div', { className: 'bp-setting-control' },
                h(Badge, { tone: view.linkTokenConfigured ? 'ok' : 'bad' }, view.linkTokenConfigured ? '已生成' : '未生成'),
                h('button', { type: 'button', className: 'bp-btn sm', disabled: busy, onClick: revealLink }, linkToken ? '隐藏口令' : '显示口令'),
                h('button', { type: 'button', className: 'bp-btn sm', disabled: busy, onClick: rotateLink }, '轮换口令'),
                h('button', { type: 'button', className: 'bp-btn sm', disabled: !linkUrls.length, onClick: copyConnection }, '复制接入'),
              ),
            ),
            h('span', { className: 'bp-setting-hint' }, '口令默认隐藏，按需读取。'),
          ),
          linkToken ? h('div', { className: 'bp-banner ok', style: { marginTop: '10px', marginBottom: 0 } }, h('div', { className: 'bp-hint' }, '节点互联口令：'), h('div', { className: 'bp-mono', style: { wordBreak: 'break-all', marginTop: '4px' } }, linkToken)) : null,
          h('div', { className: 'bp-subcard', style: { marginTop: '12px' } },
            h('h4', null, '已关联节点'),
            h('p', { className: 'bp-hint bp-line', style: { marginTop: 0, marginBottom: '8px' } }, '重启后自动重连，任务用临时凭据。'),
            peers.length === 0
              ? h('p', { className: 'bp-hint', style: { margin: 0 } }, '还没有关联节点。')
              : peers.map(peer => h('div', { key: peer.nodeId, className: 'bp-subcard' },
                  h('div', { className: 'bp-row bp-row-between' },
                    h('strong', { className: 'bp-mono', style: { wordBreak: 'break-all' } }, peer.nodeId),
                    h(Badge, { tone: peer.online ? 'ok' : 'warn' }, peer.online ? '在线' : '离线'),
                  ),
                  h('div', { className: 'bp-hint', style: { wordBreak: 'break-all' } }, peer.baseUrl || '缺少访问地址'),
                  h('div', { className: 'bp-hint' }, (peer.source === 'manual' ? '手工关联' : '任务关联') + ' · 最近连接 ' + fmtTime(peer.lastConnectedAt) + ' · 最近尝试 ' + fmtTime(peer.lastAttemptAt)),
                  peer.lastError ? h('div', { className: 'bp-hint' }, '最近失败：' + peer.lastError) : null,
                  peer.credentialConfigured === false ? h('div', { className: 'bp-hint' }, '缺少本地关联凭据，请重新添加。') : null,
                  peer.discovery
                    ? h('div', { className: 'bp-peer-discovery' },
                        h('div', { className: 'bp-row bp-row-between' },
                          h('strong', { style: { overflowWrap: 'anywhere' } }, peer.discovery.name || peer.nodeId),
                          h('span', { className: 'bp-hint' }, '协议版本 ' + (peer.discovery.protocolVersion ?? '—')),
                        ),
                        peer.discovery.description ? h('div', { className: 'bp-hint', style: { overflowWrap: 'anywhere' } }, peer.discovery.description) : null,
                        h('div', { className: 'bp-hint' }, '信息更新 ' + fmtTime(peer.discovery.fetchedAt || peer.discovery.generatedAt)),
                        h('div', { className: 'bp-hint', style: { marginTop: '6px' } }, '支持的工作流'),
                        (peer.discovery.workflows || []).length === 0
                          ? h('p', { className: 'bp-hint', style: { margin: '2px 0 0' } }, '该节点没有对当前节点开放的已发布工作流')
                          : h('div', { className: 'bp-peer-workflows' },
                              (peer.discovery.workflows || []).map((item, index) => h('div', { key: 'workflow-' + index, className: 'bp-peer-workflow', title: item.description || undefined },
                                h('span', { className: 'bp-peer-workflow-name' }, item.name || '未命名工作流'),
                                h('span', { className: 'bp-hint' }, '修订 ' + item.revision + ' · ' + (item.selfChecked ? '已自检' : '未自检')),
                              ))),
                      )
                    : h('p', { className: 'bp-hint', style: { margin: '8px 0 0' } }, '尚未交换发现信息。'),
                  peer.discoveryError ? h('div', { className: 'bp-banner warn', style: { margin: '8px 0 0' } }, '发现信息获取失败：' + peer.discoveryError) : null,
                  h('div', { className: 'bp-row', style: { marginTop: '8px' } },
                    h('button', { type: 'button', className: 'bp-btn sm', disabled: peerBusy || discoverBusyNodeId === peer.nodeId, onClick: () => refreshPeerDiscovery(peer) }, discoverBusyNodeId === peer.nodeId ? '正在获取…' : peer.discovery ? '刷新信息' : '获取信息'),
                    h('button', { type: 'button', className: 'bp-btn sm', disabled: peerBusy, onClick: () => testPeer(peer) }, '测试连接'),
                    h('button', { type: 'button', className: 'bp-btn sm danger', disabled: peerBusy, onClick: () => removePeer(peer) }, '移除'),
                  ),
                )),
          ),
          h('div', { className: 'bp-subcard', style: { marginTop: '10px' } },
            h('h4', null, '添加关联节点'),
            h(Field, { label: '对方节点地址', hint: '手工关联，不会自动发现。' }, h(TextInput, { value: peerDraft.baseUrl, placeholder: 'http://host:port', onChange: value => setPeerDraft(current => ({ ...current, baseUrl: value })) })),
            h(Field, { label: '对方互联口令', hint: '只需一方发起，成功后自动重连。' }, h(TextInput, { type: 'password', value: peerDraft.linkToken, autoComplete: 'off', placeholder: '在对方节点配置页获取', onChange: value => setPeerDraft(current => ({ ...current, linkToken: value })) })),
            h('div', { className: 'bp-row', style: { marginTop: '10px' } },
              h('button', { type: 'button', className: 'bp-btn primary', disabled: peerBusy || !peerDraft.baseUrl.trim() || !peerDraft.linkToken.trim(), onClick: addPeer }, peerBusy ? '正在连接…' : '发起关联'),
            ),
          ),
          h('div', { className: 'bp-subcard', style: { marginTop: '10px' } },
            h('h4', null, '屏蔽节点'),
            h('p', { className: 'bp-hint', style: { margin: '0 0 6px' } }, '按节点 ID 或 IP 地址拒绝入站节点协议请求；不删除已有关联，不拦截人工页面。'),
            h('p', { className: 'bp-hint', style: { margin: 0 } }, 'IP 仅匹配直连来源地址，不读取代理头，不支持网段与域名。'),
            h(Field, { label: '方式' }, h(OptionTabs, { value: blockDraft.kind, options: BLOCK_KIND_OPTIONS, onChange: value => setBlockDraft(current => ({ ...current, kind: value })), ariaLabel: '屏蔽方式' })),
            h(Field, { label: '屏蔽值' }, h(TextInput, { value: blockDraft.value, placeholder: blockDraft.kind === 'nodeId' ? '输入节点 UUID' : '输入 IP 地址，例如 192.168.1.20', onChange: value => setBlockDraft(current => ({ ...current, value })) })),
            h('div', { className: 'bp-row', style: { marginTop: '10px' } },
              h('button', { type: 'button', className: 'bp-btn primary', disabled: blockBusy || !blockDraft.value.trim(), onClick: addBlock }, blockBusy ? '正在添加…' : '添加屏蔽'),
            ),
            blocks.length === 0
              ? h('p', { className: 'bp-hint', style: { margin: '10px 0 0' } }, '尚未屏蔽任何节点。')
              : h('div', { className: 'bp-block-list' },
                  blocks.map(block => h('div', { key: block.kind + ':' + block.value, className: 'bp-block-item' },
                    h(Badge, { tone: 'info' }, block.kind === 'nodeId' ? '节点 ID' : 'IP 地址'),
                    h('span', { className: 'bp-mono bp-block-value' }, block.value),
                    block.createdAt ? h('span', { className: 'bp-hint' }, fmtTime(block.createdAt)) : null,
                    h('button', { type: 'button', className: 'bp-btn sm danger', disabled: blockBusy, onClick: () => removeBlock(block) }, '移除屏蔽'),
                  )),
                ),
          ),
        ),
        h(SectionCard, { title: '基本信息与监听' },
          h(Field, { label: '节点名称' }, h(TextInput, { value: draft.name, onChange: value => change(next => { next.name = value }) })),
          h(Field, { label: '说明' }, h(TextInput, { value: draft.description, onChange: value => change(next => { next.description = value }) })),
          h(Field, { label: '监听地址', hint: '默认仅本机。' }, h(TextInput, { value: draft.host, onChange: value => change(next => { next.host = value }) })),
          h(Field, { label: '端口', hint: '默认 8657。' }, h(TextInput, { type: 'number', value: draft.port, onChange: value => change(next => { next.port = Number(value) }) })),
          h(CheckField, { checked: draft.remoteAccess === true, label: '允许非本机访问', hint: '开启后需口令，回环免口令。', onChange: value => change(next => { next.remoteAccess = value; if (value && ['127.0.0.1', '::1'].includes(next.host)) next.host = '0.0.0.0'; if (!value) next.host = '127.0.0.1' }) }),
          h('div', { className: 'bp-setting' },
            h('div', { className: 'bp-setting-line' },
              h('span', { className: 'bp-setting-title' }, '访问口令'),
              h('div', { className: 'bp-setting-control' },
                h(Badge, { tone: view.tokenConfigured ? 'ok' : 'bad' }, view.tokenConfigured ? '已生成' : '缺少口令'),
                h('button', { type: 'button', className: 'bp-btn sm', disabled: busy, onClick: revealAccessToken }, token ? '隐藏口令' : '显示口令'),
                h('button', { type: 'button', className: 'bp-btn sm', disabled: busy, onClick: rotate }, '轮换口令'),
              ),
            ),
            h('span', { className: 'bp-setting-hint' }, '口令默认隐藏，按需读取。'),
          ),
        ),
      )

      const execSection = h('div', { className: 'bp-stack' },
        h(SectionCard, { title: '工作与权限' },
          h(ChoiceSetting, { label: '工作模式', hint: '决定任务如何路由。', options: WORK_MODE_OPTIONS, value: WORK_MODE_OPTIONS.some(([value]) => value === draft.workMode) ? draft.workMode : 'resource', onChange: value => change(next => { next.workMode = value }), detail: WORK_MODE_DETAIL }),
          h(ChoiceSetting, { label: '调度许可', hint: '只影响提示，不改权限。', options: SCHEDULING_GUIDANCE_OPTIONS, value: SCHEDULING_GUIDANCE_OPTIONS.some(([value]) => value === draft.schedulingGuidance) ? draft.schedulingGuidance : 'inferred', onChange: value => change(next => { next.schedulingGuidance = value }), detail: SCHEDULING_DETAIL }),
          h(CheckField, { checked: draft.allowForward !== false, label: '允许转发', hint: '可转交其他关联节点。', onChange: value => change(next => { next.allowForward = value }) }),
          h(CheckField, { checked: draft.allowExecute !== false, label: '允许执行', hint: '本节点可接收并执行。', onChange: value => change(next => { next.allowExecute = value }) }),
        ),
        h(SectionCard, { title: '工作模型' },
          h(ChoiceSetting, { label: '模型来源', hint: view.modelCatalog?.defaultSelection ? '默认：' + view.modelCatalog.defaultSelection.provider + ' / ' + view.modelCatalog.defaultSelection.model : '没有可继承的默认模型。', options: MODEL_MODE_OPTIONS, value: MODEL_MODE_OPTIONS.some(([value]) => value === draft.model.mode) ? draft.model.mode : 'inherit', onChange: value => change(next => { next.model.mode = value }), detail: MODEL_SOURCE_DETAIL }),
          draft.model.mode === 'fixed' ? h(Field, { label: 'Provider' }, h('select', { className: 'bp-select', value: draft.model.provider, onChange: e => change(next => { next.model.provider = e.target.value; next.model.model = ''; next.model.reasoningEffort = '' }) },
            h('option', { value: '' }, '选择 Provider'), providers.map(provider => h('option', { key: provider, value: provider }, provider)),
          )) : null,
          draft.model.mode === 'fixed' ? h(Field, { label: '模型', hint: '自检会调用模型，失败不改绑定。' }, h('select', { className: 'bp-select', value: draft.model.model, onChange: e => change(next => { next.model.model = e.target.value; next.model.reasoningEffort = '' }) },
            h('option', { value: '' }, '选择模型'), fixedModels.map(model => h('option', { key: model.id, value: model.id }, model.name + ' · ' + model.id)),
          )) : null,
          h(Field, { label: '推理强度', hint: '留空用默认值。' }, h(TextInput, { value: draft.model.reasoningEffort || '', onChange: value => change(next => { next.model.reasoningEffort = value }) })),
        ),
        h(SectionCard, { title: '工作区' },
          h(Field, { label: '工作区根目录', hint: '任务独立读写，不改来源。' }, h(TextInput, { value: draft.workspace.rootDir, onChange: value => change(next => { next.workspace.rootDir = value }) })),
          h(Field, { label: '保留天数' }, h(TextInput, { type: 'number', value: draft.workspace.retentionDays, onChange: value => change(next => { next.workspace.retentionDays = Number(value) }) })),
        ),
      )
      const resourcesSection = h('div', { className: 'bp-stack' },
        h(SectionCard, {
          title: '资源与授权',
          actions: h('button', { type: 'button', className: 'bp-btn', onClick: addResource }, '＋ 添加资源'),
        },
          draft.resources.length === 0
            ? h('p', { className: 'bp-hint', style: { margin: 0 } }, '尚未配置资源。')
            : h('div', null, draft.resources.map(resource => {
                const type = view.resourceTypes[resource.kind] || { actions: [], label: resource.kind }
                const appliedResource = view.applied?.resources?.find(item => item.id === resource.id)
                const checked = view.appliedCheck?.resources?.[resource.id]
                const secretState = authSecretState(draft, resource.id)
                const resourceDirty = !appliedResource || JSON.stringify(resource) !== JSON.stringify(appliedResource) || Boolean((secrets[resource.id] || '').trim())
                const expanded = expandedResources[resource.id] === true
                return h('div', { key: resource.id, className: 'bp-resource-item' },
                  h('div', { className: 'bp-resource-summary' },
                    h('button', { type: 'button', className: 'bp-resource-toggle', 'aria-expanded': expanded, onClick: () => toggleResourceExpanded(resource.id) },
                      h('span', { className: 'bp-resource-toggle-caret', 'aria-hidden': 'true' }, expanded ? '▾' : '▸'),
                      h('span', { className: 'bp-resource-toggle-name' }, resource.name || '未命名资源'),
                      h('span', { className: 'bp-hint' }, type.label || resource.kind),
                    ),
                    h('div', { className: 'bp-row' },
                      !appliedResource ? h(Badge, { tone: 'warn' }, '尚未保存')
                        : resourceDirty ? h(Badge, { tone: 'warn' }, '保存后可检查资源')
                        : checked ? h(Badge, { tone: checked.status === 'ok' ? 'ok' : 'bad' }, checked.status === 'ok' ? '资源检查通过' : '资源不可用') : h(Badge, { tone: 'warn' }, '尚未检查'),
                      h('button', { type: 'button', className: 'bp-btn sm danger', onClick: () => removeResource(resource.id) }, '移除'),
                    ),
                  ),
                  expanded ? h('div', { className: 'bp-resource-body' },
                    h(Field, { label: '名称' }, h(TextInput, { value: resource.name, onChange: value => change(next => { next.resources.find(item => item.id === resource.id).name = value }) })),
                    h(ChoiceSetting, { label: '类型', options: Object.entries(view.resourceTypes).map(([key, item]) => [key, item.label]), value: resource.kind, onChange: value => change(next => { const item = next.resources.find(r => r.id === resource.id); item.kind = value; item.ceiling = [] }) }),
                    h(Field, { label: '地址', hint: type.locator || '资源位置' }, h(TextInput, { value: resource.locator, onChange: value => change(next => { next.resources.find(item => item.id === resource.id).locator = value }) })),
                    h(ChoiceSetting, { label: '登录方式', options: AUTH_METHOD_OPTIONS, value: resource.auth.method, onChange: value => { change(next => { const item = next.resources.find(r => r.id === resource.id); item.auth.method = value; item.auth.username = '' }); setSecrets(current => ({ ...current, [resource.id]: '' })) } }),
                    resource.kind !== 'local' ? h('p', { className: 'bp-hint', style: { margin: '6px 0 0' } },
                      resource.auth.method === 'none'
                        ? (resource.kind === 'git' ? '私有 Git 仓库需要登录时，请选择访问令牌或用户名与口令并填写凭据。' : '需要登录时，请选择用户名与口令并填写凭据。')
                        : (resource.kind === 'git' ? 'Git 凭据需有仓库读取权限；切换登录方式后需重新填写凭据与用户名。' : '登录凭据需有访问权限；切换登录方式后需重新填写凭据与用户名。'),
                    ) : null,
                    resource.auth.method === 'basic' ? h(Field, { label: '用户名' }, h(TextInput, { value: resource.auth.username || '', onChange: value => change(next => { next.resources.find(item => item.id === resource.id).auth.username = value }) })) : null,
                    resource.auth.method !== 'none' && secretState.saved
                      ? h(Field, { label: '登录凭据', hint: '凭据仅提交给 DSH，不回显。' },
                          h('div', { className: 'bp-row' },
                            h('input', { key: 'secret', className: 'bp-input', style: { flex: '1 1 160px', width: 'auto' }, type: 'password', autoComplete: 'new-password', placeholder: '已保存，留空保持不变', value: secrets[resource.id] || '', onChange: e => setSecrets(current => ({ ...current, [resource.id]: e.target.value })) }),
                            h(Badge, { tone: 'ok' }, '凭据已保存'),
                          ),
                        )
                      : resource.auth.method !== 'none' ? h(Field, { label: '登录凭据', hint: '随保存写入，必填。' },
                          h('input', { key: 'secret', className: 'bp-input', style: { flex: '1 1 160px', width: 'auto' }, type: 'password', autoComplete: 'new-password', placeholder: '输入凭据', value: secrets[resource.id] || '', onChange: e => setSecrets(current => ({ ...current, [resource.id]: e.target.value })) }),
                        ) : null,
                    h(Field, { label: '节点最多允许', hint: '工作流只能收窄。' },
                      type.actions.map(action => h('label', { key: action, className: 'bp-check', style: { marginRight: '12px' } },
                        h('input', { type: 'checkbox', checked: resource.ceiling.some(item => item.action === action), onChange: e => toggleGrant(resource, action, e.target.checked) }), view.actions[action]?.label || action,
                      )),
                    ),
                    h('div', { className: 'bp-row', style: { marginTop: '10px' } },
                      h('button', { type: 'button', className: 'bp-btn sm', disabled: busy || !appliedResource || resourceDirty, onClick: () => checkForResource(resource.id) }, '检查资源'),
                      !appliedResource || resourceDirty ? h('span', { className: 'bp-hint' }, '保存后可检查资源。') : checked?.message ? h('span', { className: 'bp-hint' }, checked.message) : null,
                    ),
                    !resourceDirty && checked?.verification ? h(ResourceVerification, { verification: checked.verification, actions: view.actions }) : null,
                  ) : null,
                )
              })),
        ),
      )
      return h('div', { className: 'bp-node' },
        h(PageHeader, { title: '节点配置', subtitle: '保存后立即生效；自检只是提示。' },
          h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: load }, '重新读取'),
        ),
        lifecycle,
        h('div', { className: 'bp-node-layout' },
          h('nav', { className: 'bp-node-nav', 'aria-label': '节点配置分组' },
            [['overview', '概览'], ['connection', '连接与访问'], ['runtime', '执行配置'], ['resources', '资源与授权']].map(([id, label]) => h('button', {
              key: id, type: 'button', className: 'bp-node-nav-item' + (section === id ? ' on' : ''), 'aria-pressed': section === id, onClick: () => setSection(id),
            }, label)),
          ),
          h('div', { className: 'bp-node-content' },
            section === 'overview' ? overviewSection : section === 'connection' ? connectionSection : section === 'runtime' ? execSection : resourcesSection,
          ),
        ),
        dialog,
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

    const blankFlowNode = () => ({ name: '', task: '', outcomes: [{ label: '完成', next: null, newSession: false }] })
    const flowNodeAt = (flow, path) => {
      let current = flow
      for (const index of path) current = current?.outcomes?.[index]?.next || null
      return current
    }

    function WorkflowConfigurationPanel({ notify, setError }) {
      const [data, setData] = useState(null)
      const [node, setNode] = useState(null)
      const [selectedId, setSelectedId] = useState('')
      const [editor, setEditor] = useState(null)
      const [aiPrompt, setAiPrompt] = useState('')
      const [createMode, setCreateMode] = useState('manual')
      const [showRun, setShowRun] = useState(false)
      const [accessNodeText, setAccessNodeText] = useState('')
      const [busy, setBusy] = useState(false)
      const { confirm, dialog } = useConfirmDialog()
      const load = useCallback(async (preferId = '') => {
        try {
          const [workflows, nodeView] = await Promise.all([rpc('workflows.list'), rpc('nodeConfiguration.get')])
          setData(workflows); setNode(nodeView)
          const target = preferId || selectedId
          const record = workflows.workflows.find(item => item.id === target)
          if (record) { setSelectedId(record.id); setEditor(editableDraft(record.draft)); setAccessNodeText((record.draft.access?.nodeIds || []).join('\n')) }
        } catch (error) { setError(error.message) }
      }, [selectedId])
      useEffect(() => { load() }, [])
      const blankDraft = () => ({ name: '', description: '', resources: [], permissions: [], access: { scope: 'owner', nodeIds: [] }, flow: blankFlowNode(), taskPromptTemplate: { prompt: '', inputs: [] } })
      const editableDraft = draft => { const next = clone(draft || blankDraft()); next.taskPromptTemplate = templateEditorDraft(next.taskPromptTemplate); return next }
      const changeTemplate = mutate => change(next => { const current = templateEditorDraft(next.taskPromptTemplate); mutate(current); next.taskPromptTemplate = current })
      const addTemplateInput = () => changeTemplate(next => { if (next.inputs.length < TASK_TEMPLATE_INPUT_LIMIT) next.inputs.push({ label: '', hint: '', defaultValue: '', required: false }) })
      const removeTemplateInput = index => changeTemplate(next => { next.inputs.splice(index, 1) })
      const clearTaskTemplate = () => change(next => { next.taskPromptTemplate = { prompt: '', inputs: [] } })
      const choose = record => { setSelectedId(record.id); setEditor(editableDraft(record.draft)); setAccessNodeText((record.draft.access?.nodeIds || []).join('\n')); setCreateMode('manual'); setShowRun(false) }
      const startNew = () => { setSelectedId(''); setEditor(blankDraft()); setAccessNodeText(''); setCreateMode('manual'); setAiPrompt(''); setShowRun(false) }
      const goBack = () => { setSelectedId(''); setEditor(null); setAccessNodeText(''); setCreateMode('manual'); setShowRun(false) }
      const change = mutate => setEditor(current => { const next = clone(current); mutate(next); return next })
      const save = async () => {
        const result = await rpc('workflow.save', { workflow: editor, expectedRevision: editor.revision })
        setSelectedId(result.id); setEditor(editableDraft(result.draft)); setAccessNodeText((result.draft.access?.nodeIds || []).join('\n')); return result
      }
      const act = async (fn, message) => {
        if (busy) return
        setError(''); setBusy(true)
        try { const result = await fn(); if (message) notify(message); await load(result?.id || selectedId) }
        catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const writeConfirmOptions = { title: '确认真实写入验证', message: WRITE_CONFIRM_WARNING, confirmLabel: '确认并继续', tone: 'danger' }
      const proposedNote = () => (editor?.proposedResources || []).length ? ' 提议资源已写入。' : ''
      const saveAndCheck = async () => {
        if (busy) return
        const needsWriteConfirm = workflowNeedsWriteConfirm(editor, node)
        if (needsWriteConfirm && !(await confirm(writeConfirmOptions))) return
        setError(''); setBusy(true)
        try {
          const saved = await save()
          const check = await rpc('workflow.check', { id: saved.id, ...(needsWriteConfirm ? { confirmWriteActions: true } : {}) })
          await load(saved.id)
          notify((check.ok ? '自检通过。' : '自检完成，存在提示，可查看结果。') + proposedNote())
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const publish = async () => {
        if (busy) return
        setError(''); setBusy(true)
        try {
          const saved = await save()
          await rpc('workflow.publish', { id: saved.id })
          await load(saved.id)
          notify('工作流已发布。' + proposedNote())
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      const compose = async () => {
        if (busy || !aiPrompt.trim()) return
        if (aiPrompt.trim().length > COMPOSE_INPUT_LIMIT) { setError(`生成输入超过 ${COMPOSE_INPUT_LIMIT} 字符上限（当前 ${aiPrompt.trim().length}）。`); return }
        setError(''); setBusy(true)
        try {
          const result = await rpc('workflow.compose', { description: aiPrompt })
          setSelectedId(''); setEditor(clone(result.draft)); setAccessNodeText((result.draft.access?.nodeIds || []).join('\n')); setCreateMode('manual'); notify('草稿已生成，可继续修改或发布。')
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      if (!data || !node) return h('div', { className: 'bp-card bp-empty' }, '正在读取工作流…')
      const resources = node.applied?.resources || []
      const record = data.workflows.find(item => item.id === selectedId)
      const availableForRun = Boolean(record?.published && record?.availability?.available)
      const creating = Boolean(editor && !editor.id)
      const templateDraft = templateEditorDraft(editor?.taskPromptTemplate)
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
      const removeProposal = key => change(next => {
        next.proposedResources = (next.proposedResources || []).filter(item => item.key !== key)
        next.resources = (next.resources || []).filter(item => item !== key)
        next.permissions = (next.permissions || []).filter(item => item.resourceId !== key)
      })
      const addStartNode = () => change(next => { next.flow = blankFlowNode() })
      const actionLabel = action => data.actions[action]?.label || action
      const editorActions = editor ? [
            h('button', { key: 'check', type: 'button', className: 'bp-btn', disabled: busy, onClick: saveAndCheck }, busy ? '正在检查…' : '自检'),
            h('button', { key: 'publish', type: 'button', className: 'bp-btn primary', disabled: busy, onClick: publish }, busy ? '正在发布…' : '发布'),
            availableForRun ? h('button', { key: 'run', type: 'button', className: 'bp-btn', 'aria-expanded': showRun, onClick: () => setShowRun(open => !open) }, showRun ? '收起任务表单' : '发起任务') : null,
            editor.id ? h('button', { key: 'archive', type: 'button', className: 'bp-btn danger', disabled: busy, onClick: () => act(async () => { const result = await rpc('workflow.archive', { id: editor.id }); setEditor(null); setShowRun(false); setCreateMode('manual'); return result }, '工作流已归档。') }, '归档') : null,
          ].filter(Boolean) : []
      const workflowList = data.workflows.length === 0
        ? h('p', { className: 'bp-hint bp-wf-side-empty', style: { margin: 0 } }, '还没有工作流。')
        : data.workflows.map(item => h('button', {
            key: item.id, type: 'button', className: 'bp-wf-item' + (item.id === selectedId ? ' on' : ''), 'aria-pressed': item.id === selectedId, onClick: () => choose(item),
          },
            h('span', { className: 'bp-wf-item-name' }, item.draft.name || '未命名工作流'),
            h('span', { className: 'bp-wf-item-badges' },
              h(Badge, { tone: item.published ? 'ok' : 'warn' }, item.published ? '已发布修订 ' + item.published.revision : '尚未发布'),
              item.published ? h(Badge, { tone: item.availability?.selfChecked ? 'ok' : '' }, item.availability?.selfChecked ? '已完成自检' : '未自检') : null,
            ),
          ))
      const composeCard = h(SectionCard, {
        title: '用描述生成草稿',
      },
        h(Field, { label: '生成描述', hint: (String(editor?.name || '').trim() || String(editor?.description || '').trim() || (editor?.resources || []).length || (editor?.permissions || []).length || (editor?.proposedResources || []).length) ? '生成会替换当前新建草稿。' : '生成后可继续修改或发布。' },
          h(TextArea, { value: aiPrompt, rows: 5, placeholder: '描述目标，或粘贴流水线文件。', onChange: setAiPrompt }),
        ),
        h('div', { className: 'bp-actions bp-actions-right' },
          h('button', { type: 'button', className: 'bp-btn primary', disabled: busy || !aiPrompt.trim(), onClick: compose }, busy ? '正在生成…' : '生成草稿'),
        ),
      )
      const editorView = !editor
        ? h('div', { className: 'bp-wf-main bp-card bp-wf-empty' },
            h('h3', { style: { margin: '0 0 6px' } }, '选择一个工作流'),
            h('p', { className: 'bp-hint', style: { margin: 0 } }, '从左侧选择，或新建。'),
          )
        : h('div', { className: 'bp-wf-main' },
            h('section', { className: 'bp-card bp-wf-editor-head' },
              h('button', { type: 'button', className: 'bp-btn bp-wf-back', onClick: goBack }, '← 返回列表'),
              h('div', { className: 'bp-wf-editor-top' },
                h('div', { style: { minWidth: 0 } },
                  h('h3', { className: 'bp-wf-editor-title' }, creating ? '新建工作流' : (editor.name || '未命名工作流')),
                  h('div', { className: 'bp-wf-editor-badges' },
                    creating ? h(Badge, { tone: 'warn' }, '新建未发布') : h(Badge, { tone: 'info' }, '草稿修订 ' + editor.revision),
                    record?.published ? h(Badge, { tone: 'info' }, '已发布修订 ' + record.published.revision) : null,
                    record?.published ? h(Badge, { tone: record.availability?.selfChecked ? 'ok' : '' }, record.availability?.selfChecked ? '已完成自检' : '未自检') : null,
                    record?.published ? h(Badge, { tone: 'info' }, '调用范围：' + workflowAccessScopeLabel(record.published.access?.scope)) : null,
                  ),
                ),
                creating && createMode === 'ai' ? null : h('div', { className: 'bp-wf-editor-actions' }, editorActions),
              ),
              creating ? h(ChoiceSetting, { label: '创建方式', hint: '手动填写或由 AI 生成。', options: CREATE_MODE_OPTIONS, value: createMode, onChange: setCreateMode }) : null,
            ),
            creating && createMode === 'ai' ? composeCard : h('div', { className: 'bp-stack' },
              availableForRun && showRun ? h(WorkflowRunPanel, { notify, setError, initialWorkflowId: record.id, localNodeId: node?.nodeId || '' }) : null,
           h(SectionCard, { title: '基本信息' },
              h(Field, { label: '名称' }, h(TextInput, { value: editor.name, onChange: value => change(next => { next.name = value }) })),
              h(Field, { label: '描述' }, h(TextArea, { value: editor.description, rows: 3, onChange: value => change(next => { next.description = value }) })),
           ),
           h(SectionCard, { title: '任务提示词模板', description: '发起任务时带给 AI 的提示。',
             actions: h('div', { className: 'bp-row' },
               h('button', { type: 'button', className: 'bp-btn sm', disabled: templateDraft.inputs.length >= TASK_TEMPLATE_INPUT_LIMIT, onClick: addTemplateInput }, '＋ 添加输入项'),
               templateDraft.prompt || templateDraft.inputs.length ? h('button', { type: 'button', className: 'bp-btn sm ghost', onClick: clearTaskTemplate }, '清空模板') : null,
             ),
           },
             h(Field, { label: '固定提示词', hint: '提交时原样带给 AI。' }, h(TextArea, { value: templateDraft.prompt, rows: 4, placeholder: '写给执行节点的固定要求，例如交付格式与边界。', onChange: value => changeTemplate(next => { next.prompt = value }) })),
             templateDraft.inputs.length === 0
               ? h('p', { className: 'bp-hint', style: { margin: 0 } }, '还没有输入项。')
               : templateDraft.inputs.map((input, index) => h('div', { key: 'wf-template-' + index, className: 'bp-subcard' },
                   h('div', { className: 'bp-row bp-row-between' },
                     h('span', { className: 'bp-hint' }, '输入 ' + (index + 1) + ' / ' + TASK_TEMPLATE_INPUT_LIMIT),
                     h('button', { type: 'button', className: 'bp-btn sm danger', onClick: () => removeTemplateInput(index) }, '删除'),
                   ),
                   h(Field, { label: '字段名称', hint: '提示里显示的名称。' }, h(TextInput, { value: input.label, placeholder: '例如：验收标准', onChange: value => changeTemplate(next => { next.inputs[index].label = value }) })),
                   h(Field, { label: '默认值', hint: '发起时未填写就用它。' }, h(TextInput, { value: input.defaultValue, placeholder: '留空表示没有默认值', onChange: value => changeTemplate(next => { next.inputs[index].defaultValue = value }) })),
                   h(Field, { label: '填写说明', hint: '只给发起人看。' }, h(TextInput, { value: input.hint, placeholder: '例如：填分支名或版本号', onChange: value => changeTemplate(next => { next.inputs[index].hint = value }) })),
                   h(Check, { checked: input.required, label: '必填', onChange: value => changeTemplate(next => { next.inputs[index].required = value }) }),
                 )),
             h('p', { className: 'bp-hint' }, '模板只辅助发起任务，不参与执行逻辑，最多 ' + TASK_TEMPLATE_INPUT_LIMIT + ' 项。'),
             h('p', { className: 'bp-hint' }, '必填项没有默认值时，发起人必须填写才能提交。'),
           ),
           h(SectionCard, { title: '调用范围' },
             h(ChoiceSetting, {
               label: '范围',
               hint: '修改随下次发布生效。',
               options: WORKFLOW_ACCESS_SCOPE_OPTIONS,
               value: WORKFLOW_ACCESS_SCOPE_OPTIONS.some(([value]) => value === (editor.access?.scope || 'owner')) ? (editor.access?.scope || 'owner') : 'owner',
               onChange: scope => {
                 change(next => { next.access = { scope, nodeIds: scope === 'nodes' ? (next.access?.nodeIds || []) : [] } })
                 if (scope !== 'nodes') setAccessNodeText('')
               },
               detail: ACCESS_SCOPE_DETAIL,
             }),
             (editor.access?.scope || 'owner') === 'nodes'
               ? h(Field, { label: '节点名单', hint: '每行一个 UUID，已保留 ' + ((editor.access?.nodeIds || []).length) + ' 个。' },
                   h(TextArea, { value: accessNodeText, rows: 4, placeholder: '每行一个 UUID，可用逗号分隔', onChange: value => { setAccessNodeText(value); change(next => { next.access = { scope: 'nodes', nodeIds: parseAccessNodeIds(value) } }) } }),
                 )
               : null,
           ),
           h(SectionCard, { title: '节点流程' },
             editor.flow
                ? h(FlowTreeEditor, { key: editor.id || selectedId || 'new', flow: editor.flow, change })
               : h('div', null,
                     h('p', { className: 'bp-hint', style: { margin: 0 } }, '还没有节点。'),
                    h('div', { className: 'bp-actions', style: { marginTop: '10px' } },
                      h('button', { type: 'button', className: 'bp-btn', onClick: addStartNode }, '＋ 添加起始节点'),
                    ),
                  ),
            ),
            h(SectionCard, { title: '资源与权限' },
              (editor.proposedResources || []).length > 0 ? h('div', { className: 'bp-resource-block' },
                h('div', { className: 'bp-resource-head' },
                  h('strong', null, 'AI 提议资源'),
                  h('span', { className: 'bp-hint' }, '发布或自检时写入，凭据后填。'),
                ),
                ...(editor.proposedResources || []).map(proposal => h('div', { key: proposal.key, className: 'bp-task-file', style: { marginTop: '6px', alignItems: 'flex-start' } },
                  h('div', { style: { minWidth: 0 } },
                    h('div', null, (proposal.name || proposal.key) + ' · ' + (node.resourceTypes[proposal.kind]?.label || proposal.kind)),
                    h('div', { className: 'bp-hint', style: { overflowWrap: 'anywhere' } }, proposal.locator || '缺少地址'),
                    h('div', { className: 'bp-hint' }, '申请动作：' + ((proposal.ceiling || []).map(item => actionLabel(item.action)).join('、') || '无') + ' · 登录方式：' + (proposal.auth?.method === 'token' ? '访问令牌' : proposal.auth?.method === 'basic' ? '用户名与口令' : '无需登录')),
                  ),
                  h('button', { type: 'button', className: 'bp-btn ghost', disabled: busy, onClick: () => removeProposal(proposal.key) }, '移除'),
                )),
              ) : null,
              resources.length === 0
                ? h('p', { className: 'bp-hint', style: { margin: 0 } }, '节点还没有可用资源。')
                : resources.map(resource => {
                    const selectedResource = (editor.resources || []).includes(resource.id)
                    const actions = node.resourceTypes[resource.kind]?.actions || []
                    return h('div', { key: resource.id, className: 'bp-resource-block' },
                      h('div', { className: 'bp-resource-head' },
                        h(Check, { checked: selectedResource, label: resource.name + ' · ' + (node.resourceTypes[resource.kind]?.label || resource.kind), onChange: value => toggleResource(resource.id, value) }),
                        selectedResource ? h('span', { className: 'bp-hint' }, '已选动作 ' + (editor.permissions || []).filter(item => item.resourceId === resource.id).length + ' / ' + actions.length) : null,
                      ),
                      selectedResource ? h('div', { className: 'bp-resource-matrix' },
                        h('div', { className: 'bp-perm-wrap' },
                          h('table', { className: 'bp-perm-table' },
                            h('thead', null, h('tr', null,
                              h('th', { scope: 'col' }, '动作'), h('th', { scope: 'col' }, '授权'), h('th', { scope: 'col' }, '必需'), h('th', { scope: 'col' }, '节点上限'),
                            )),
                            h('tbody', null, actions.map(action => {
                              const allowed = (resource.ceiling || []).some(item => item.action === action)
                              const selected = hasPermission(resource.id, action)
                              const permission = (editor.permissions || []).find(item => item.resourceId === resource.id && item.action === action)
                              return h('tr', { key: action },
                                h('td', null, actionLabel(action)),
                                h('td', null, h('input', { type: 'checkbox', 'aria-label': actionLabel(action) + ' 授权', checked: selected, onChange: e => togglePermission(resource.id, action, e.target.checked) })),
                                h('td', null, selected
                                  ? h('label', { className: 'bp-check' },
                                      h('input', { type: 'checkbox', 'aria-label': actionLabel(action) + ' 必需', checked: permission?.required === true, onChange: e => setRequired(resource.id, action, e.target.checked) }),
                                      permission?.required === true ? '必需' : '可选',
                                    )
                                  : h('span', { className: 'bp-hint' }, '—')),
                                h('td', null, h(Badge, { tone: allowed ? 'ok' : 'bad' }, allowed ? '节点允许' : '节点上限不允许')),
                              )
                            })),
                          ),
                        ),
                      ) : null,
                    )
                  }),
              h('p', { className: 'bp-hint bp-line' }, '仅可收窄授权，自检后生效。'),
            ),
            record ? h(SectionCard, {
              title: '自检与发布',
              description: record.published ? '已发布修订 ' + record.published.revision + '；自检可选。' : '尚未发布；自检可选。',
            },
              h('div', { className: 'bp-row' },
                h(Badge, { tone: record.draftCheck?.ok ? 'ok' : (record.draftCheck?.blockers || []).some(item => item.advisory !== true) ? 'bad' : 'warn' }, record.draftCheck ? (record.draftCheck.ok ? '草稿自检通过' : (record.draftCheck.blockers || []).some(item => item.advisory !== true) ? '草稿存在结构问题' : '自检有提示') : '草稿尚未检查'),
                record.published ? h(Badge, { tone: record.availability?.selfChecked ? 'ok' : '' }, record.availability?.selfChecked ? '发布修订已完成自检' : '发布修订未自检') : null,
              ),
              (record.draftCheck?.blockers || []).map((item, index) => h('div', { key: index, className: 'bp-banner err', style: { margin: '8px 0 0' } }, item.message)),
              (record.draftCheck?.narrowed || []).map((item, index) => h('div', { key: index, className: 'bp-banner', style: { margin: '8px 0 0' } }, '已收窄：' + item.message)),
              (record.draftCheck?.effective || []).length ? h('p', { className: 'bp-hint' }, '实际授权：' + record.draftCheck.effective.map(item => actionLabel(item.action)).join('、')) : h('p', { className: 'bp-hint' }, '尚无已验证授权。'),
              (record.draftCheck?.resourceWarnings || []).map((item, index) => h('div', { key: index, className: 'bp-banner warn', style: { margin: '8px 0 0' } }, item.message || item)),
              (editor.resources || []).map(resourceId => {
                const verification = node.appliedCheck?.resources?.[resourceId]?.verification
                if (!verification) return null
                const applied = resources.find(item => item.id === resourceId)
                return h('div', { key: resourceId, style: { marginTop: '10px' } },
                  h('div', { className: 'bp-hint', style: { fontWeight: 600 } }, (applied?.name || resourceId) + ' · 写入能力真实验证'),
                  h(ResourceVerification, { verification, actions: data.actions || node.actions }),
                )
              }),
              (record.availability?.blockers || []).length && record.published ? h('p', { className: 'bp-hint' }, '提示：' + record.availability.blockers.map(item => item.message).join('；')) : null,
            ) : h(SectionCard, {
              title: '自检与发布',
              description: '填写完成后可发布。',
            }),
            ))
      return h('div', { className: 'bp-workflow-page' },
        h(PageHeader, { title: '工作流', subtitle: '发布后可发起工作流任务。' },
          h('button', { type: 'button', className: 'bp-btn', disabled: busy, onClick: () => act(async () => { await load(); return null }) }, '刷新'),
          h('button', { type: 'button', className: 'bp-btn primary', onClick: startNew }, '＋ 新建工作流'),
        ),
        h('div', { className: 'bp-workflow' + (editor ? ' has-editor' : '') },
          h('aside', { className: 'bp-wf-side', 'aria-label': '工作流列表' },
            h('div', { className: 'bp-wf-side-title' }, '工作流列表'),
            workflowList,
          ),
          editorView,
        ),
         dialog,
       )
     }

    const sameFlowPath = (a, b) => a.length === b.length && a.every((value, index) => value === b[index])

    function FlowNodeCard({ node, path, isRoot, selected, outcomes, onSelect }) {
      const nextCount = outcomes.filter(outcome => outcome.next).length
      return h('button', { type: 'button', className: 'bp-flow-nodecard' + (selected ? ' on' : ''), 'aria-pressed': selected, 'aria-label': (isRoot ? '启动节点：' : '节点：') + (node.name || '未命名节点') + '，结果 ' + outcomes.length + ' 个，后续节点 ' + nextCount + ' 个', onClick: () => onSelect(path) },
        isRoot ? h('span', { className: 'bp-flow-nodecard-root' }, '启动') : null,
        h('span', { className: 'bp-flow-nodecard-name' }, node.name || '未命名节点'),
        h('span', { className: 'bp-flow-nodecard-meta' }, '结果 ' + outcomes.length + ' · 后续 ' + nextCount + (outcomes.length > nextCount ? ' · 终止 ' + (outcomes.length - nextCount) : '')),
      )
    }

    function FlowTreeBranch({ node, path, isRoot, selectedPath, selectedOutcome, onSelectNode, onSelectOutcome }) {
      const outcomes = node.outcomes || []
      return h('div', { className: 'bp-flow-branch' },
        h(FlowNodeCard, { node, path, isRoot, selected: sameFlowPath(selectedPath, path), outcomes, onSelect: onSelectNode }),
        outcomes.some(outcome => outcome.next)
          ? h('div', { className: 'bp-flow-branches' },
              outcomes.map((outcome, index) => outcome.next ? h('div', { key: 'edge-' + index, className: 'bp-flow-edge' },
                h('button', { type: 'button', className: 'bp-flow-edge-label' + (sameFlowPath(selectedPath, path) && selectedOutcome === index ? ' on' : ''), 'aria-pressed': sameFlowPath(selectedPath, path) && selectedOutcome === index, 'aria-label': '结论「' + (outcome.label || '未命名结论') + '」，进入 ' + (outcome.next.name || '未命名节点'), onClick: () => onSelectOutcome(path, index) }, (outcome.label || '未命名结论') + ' → ' + (outcome.next.name || '未命名节点')),
                h('span', { className: 'bp-flow-edge-line', 'aria-hidden': 'true' }),
                h(FlowTreeBranch, { node: outcome.next, path: [...path, index], selectedPath, selectedOutcome, onSelectNode, onSelectOutcome }),
              ) : null),
            )
          : null,
      )
    }

    function FlowTreeEditor({ flow, change }) {
      const [selectedPath, setSelectedPath] = useState([])
      const [selectedOutcome, setSelectedOutcome] = useState(null)
      const node = flowNodeAt(flow, selectedPath)
      const outcomes = node?.outcomes || []
      const outcome = selectedOutcome === null ? null : outcomes[selectedOutcome] || null
      useEffect(() => {
        if (!flowNodeAt(flow, selectedPath)) { setSelectedPath([]); setSelectedOutcome(null); return }
        if (selectedOutcome !== null && !outcomes[selectedOutcome]) setSelectedOutcome(null)
      }, [flow, selectedPath, selectedOutcome])
      const updateNode = (path, mutate) => change(next => { const target = flowNodeAt(next.flow, path); if (target) mutate(target) })
      const selectNode = path => { setSelectedPath(path); setSelectedOutcome(null) }
      const selectOutcome = (path, index) => { setSelectedPath(path); setSelectedOutcome(index) }
      const addOutcome = () => {
        if (!node) return
        const index = outcomes.length
        updateNode(selectedPath, target => { target.outcomes.push({ label: '新结论', next: null, newSession: false }) })
        setSelectedOutcome(index)
      }
      const removeOutcome = index => {
        updateNode(selectedPath, target => { target.outcomes.splice(index, 1) })
        setSelectedOutcome(current => current === null ? null : current === index ? null : current > index ? current - 1 : current)
      }
      const parent = selectedPath.length ? flowNodeAt(flow, selectedPath.slice(0, -1)) : null
      const parentOutcome = selectedPath.length && parent ? parent.outcomes?.[selectedPath[selectedPath.length - 1]] || null : null
      return h('div', { className: 'bp-flow-tree-editor' },
        h('div', { className: 'bp-flow-overview' },
          h('div', { className: 'bp-flow-overview-head' },
            h('span', { className: 'bp-hint', style: { fontWeight: 600 } }, '流程总览'),
            h('span', { className: 'bp-hint' }, '点击节点或标签查看设置。'),
          ),
          h('div', { className: 'bp-flow-overview-scroll' },
            h(FlowTreeBranch, { node: flow, path: [], isRoot: true, selectedPath, selectedOutcome, onSelectNode: selectNode, onSelectOutcome: selectOutcome }),
          ),
        ),
        node ? h('div', { className: 'bp-flow-inspector' },
          h('div', { className: 'bp-flow-inspector-source' },
            parentOutcome
              ? h('span', null, '来源：', h('strong', null, parent.name || '未命名节点'), ' · 结论「', parentOutcome.label || '未命名结论', '」')
              : h('span', null, '来源：启动'),
            parentOutcome ? (parentOutcome.newSession === true ? h(Badge, { tone: 'info' }, '独立新会话') : h('span', { className: 'bp-hint' }, '沿用上一节点会话。')) : null,
          ),
          h(Field, { label: '节点名称' }, h(TextInput, { value: node.name, placeholder: '例如：汇总检查结论', onChange: value => updateNode(selectedPath, target => { target.name = value }) })),
          h(Field, { label: '任务', hint: '描述本节点要做什么。' }, h(TextArea, { value: node.task, rows: 3, onChange: value => updateNode(selectedPath, target => { target.task = value }) })),
          h('div', { className: 'bp-row bp-row-between', style: { marginTop: '12px' } },
            h('span', { className: 'bp-hint', style: { fontWeight: 600 } }, '结果'),
            h('button', { type: 'button', className: 'bp-btn sm', onClick: addOutcome }, '＋ 添加结论'),
          ),
          outcomes.length
            ? h('div', { className: 'bp-flow-outcomes' },
                outcomes.map((item, index) => h('button', { key: 'chip-' + index, type: 'button', className: 'bp-flow-outcome-chip' + (selectedOutcome === index ? ' on' : ''), 'aria-pressed': selectedOutcome === index, onClick: () => selectOutcome(selectedPath, index) },
                  h('span', { className: 'bp-flow-outcome-chip-label' }, item.label || '未命名结论'),
                  h('span', { className: 'bp-flow-outcome-chip-dest' }, item.next ? '→ ' + (item.next.name || '未命名节点') : '→ 结束流程'),
                  item.newSession === true ? h('span', { className: 'bp-flow-chip-session' }, '独立会话') : null,
                )),
              )
            : h('p', { className: 'bp-hint', style: { margin: '8px 0 0' } }, '还没有结论。'),
          outcome ? h('div', { className: 'bp-flow-outcome-edit' },
            h('div', { className: 'bp-flow-outcome-edit-head' },
              h('span', { className: 'bp-hint', style: { fontWeight: 600 } }, '结论设置'),
              outcomes.length > 1 ? h('button', { type: 'button', className: 'bp-btn sm danger', onClick: () => removeOutcome(selectedOutcome) }, '删除结论') : null,
            ),
            h(Field, { label: '结论名称' }, h(TextInput, { value: outcome.label, placeholder: '例如：检查通过', onChange: value => updateNode(selectedPath, target => { target.outcomes[selectedOutcome].label = value }) })),
            outcome.next
              ? h(CheckField, { checked: outcome.newSession === true, label: '独立新会话', hint: '不勾选则沿用当前会话。', onChange: value => updateNode(selectedPath, target => { target.outcomes[selectedOutcome].newSession = value }) })
              : null,
            h('div', { className: 'bp-actions', style: { marginTop: '10px' } },
              outcome.next
                ? h('button', { type: 'button', className: 'bp-btn sm', onClick: () => updateNode(selectedPath, target => { target.outcomes[selectedOutcome].next = null; target.outcomes[selectedOutcome].newSession = false }) }, '移除后续节点')
                : h('button', { type: 'button', className: 'bp-btn sm', onClick: () => updateNode(selectedPath, target => { target.outcomes[selectedOutcome].next = blankFlowNode(); target.outcomes[selectedOutcome].newSession = false }) }, '添加后续节点'),
            ),
            outcome.next
              ? h('div', { className: 'bp-flow-subtree' },
                  h('p', { className: 'bp-hint', style: { margin: '0 0 6px' } }, '后续节点'),
                  h('div', { className: 'bp-flow-overview-scroll' },
                    h(FlowTreeBranch, { node: outcome.next, path: [...selectedPath, selectedOutcome], selectedPath, selectedOutcome, onSelectNode: selectNode, onSelectOutcome: selectOutcome }),
                  ),
                )
              : h('p', { className: 'bp-hint', style: { margin: '10px 0 0' } }, '流程到此结束。'),
          ) : null,
        ) : null,
      )
    }

   function WorkflowRunPanel({ notify, setError, initialWorkflowId = '', localNodeId = '' }) {
      const [list, setList] = useState([])
      const [workflowId, setWorkflowId] = useState(initialWorkflowId || '')
      const [title, setTitle] = useState('')
      const [description, setDescription] = useState('')
      const [templateValues, setTemplateValues] = useState([])
      const [busy, setBusy] = useState(false)
      const refresh = useCallback(async () => {
        try {
          const data = await rpc('workflows.list')
          const available = data.workflows.filter(item => item.published && item.availability?.available)
          setList(available)
          setWorkflowId(current => {
            if (current && available.some(item => item.id === current)) return current
            if (initialWorkflowId && available.some(item => item.id === initialWorkflowId)) return initialWorkflowId
            return available[0]?.id || ''
          })
        } catch (error) { setError(error.message) }
      }, [initialWorkflowId])
      useEffect(() => { refresh() }, [refresh])
      const record = list.find(item => item.id === workflowId)
      const publishedTemplate = record?.published?.taskPromptTemplate
      const template = publishedTemplate && typeof publishedTemplate === 'object' ? publishedTemplate : null
      const composed = composeTaskDescription(template, templateValues, description)
      const missingTemplateInput = missingTaskTemplateInput(template, templateValues)
      const composedError = taskDescriptionLengthError(composed)
      const canSubmit = !busy && Boolean(record) && Boolean(title.trim()) && Boolean(composed.trim()) && !missingTemplateInput && !composedError
      const setTemplateValue = (index, value) => setTemplateValues(current => { const next = [...current]; next[index] = value; return next })
      useEffect(() => { setTemplateValues(current => current.length ? [] : current) }, [workflowId])
      const submit = async () => {
        if (!record || busy) return
        if (missingTemplateInput) { setError('必填输入「' + missingTemplateInput + '」还没有值。'); return }
        if (composedError) { setError(composedError); return }
        if (!composed.trim()) { setError('请填写任务描述。'); return }
        setError(''); setBusy(true)
        try {
          const payload = { title, description: composed }
          const workflowName = String(record.published?.name || '').trim()
          if (workflowName) payload.workflowName = workflowName
          if (localNodeId) payload.targetNodeId = localNodeId
          const task = await rpc('node.task.submit', payload)
          notify('任务已提交：' + task.taskId + '。')
          setTitle(''); setDescription(''); setTemplateValues([])
        } catch (error) { setError(error.message) } finally { setBusy(false) }
      }
      return h(SectionCard, {
        title: '发起工作流任务',
        actions: h('button', { type: 'button', className: 'bp-btn sm', onClick: refresh }, '刷新列表'),
      },
        list.length === 0
          ? h('p', { className: 'bp-hint', style: { margin: 0 } }, '还没有已发布的工作流。')
          : h('div', null,
              h(Field, { label: '工作流', hint: '仅列出已发布版本；固定所选修订。' }, h('select', { className: 'bp-select', value: workflowId, onChange: e => setWorkflowId(e.target.value) }, list.map(item => h('option', { key: item.id, value: item.id }, item.published.name + ' · 修订 ' + item.published.revision)))),
              h(Field, { label: '任务名称' }, h(TextInput, { value: title, onChange: setTitle, placeholder: '例如：检查源码' })),
              template ? h(TaskTemplateFields, { template, values: templateValues, onChangeValue: setTemplateValue }) : null,
              h(Field, { label: '任务描述', hint: template ? '可留空，由模板项组成。' : '描述目标、范围与交付物。' }, h(TextArea, { value: description, rows: 3, placeholder: template ? '补充说明（可留空）' : '写下要完成的事情', onChange: setDescription })),
              composedError ? h('div', { className: 'bp-banner err inline' }, composedError) : null,
              h('div', { className: 'bp-actions bp-actions-right' }, h('button', { type: 'button', className: 'bp-btn primary', disabled: !canSubmit, onClick: submit }, busy ? '正在提交…' : '提交任务')),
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
      const tabs = [['tasks', '任务'], ['workflows', '工作流'], ['nodeConfig', '节点配置']]
      return h('div', { className: rootClass },
        h('style', null, css),
        h('div', { className: 'bp-tabs', role: 'tablist', 'aria-label': 'dsh-dev-worker-mesh 页面' },
          tabs.map(([id, label]) => h('button', {
            key: id, type: 'button', role: 'tab',
            className: 'bp-tab ' + (tab === id ? 'on' : ''),
            'aria-selected': tab === id,
            onClick: () => { setTab(id); setError(''); setNotice('') },
          }, label)),
        ),
        h('div', { className: 'bp-notices' },
          error ? h('div', { className: 'bp-banner err' }, error) : null,
          notice ? h('div', { className: 'bp-banner ok' }, notice) : null,
        ),
        tab === 'tasks'
          ? h(TaskCenterPanel, { notify, setError })
          : tab === 'workflows'
          ? h(WorkflowConfigurationPanel, { notify, setError })
          : h(NodeConfigurationPanel, { notify, setError }),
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
