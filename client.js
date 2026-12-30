/**
 * Browser half of permanent conversation deletion.
 *
 * Registers:
 * - "Delete conversation permanently" in the shared session context menu
 *   (both the sidebar "..." menu and right-click menu);
 * - a destructive confirmation dialog in the frame-wide shell overlay; and
 * - an inline trash glyph for the menu item.
 */
window.__ModuleLoader__.load({
  id: '@stdcharly/dsh-conversation-delete',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'conversationDelete'
    const DELETE_ROUTE = 'api/conversation-delete/delete'

    const zh = {
      menuAction: '彻底删除对话',
      dialogTitle: '彻底删除对话？',
      dialogDescription: '“{title}”及其全部消息、日志和搜索记录将被永久删除，无法恢复。',
      dialogWarning: '其子对话记录、工作区归属、归档与置顶状态以及关联的定时任务也会一并清除；正在运行的任务会先被停止。共享附件、导出文件以及已上传到远端的日志副本不会被删除。',
      untitled: '未命名对话',
      deleting: '正在彻底删除…',
      confirm: '彻底删除',
      cancel: '取消',
      close: '关闭',
      'error.failed': '彻底删除失败，请重试。',
      'error.sessionActive': '无法停止正在运行的对话，请先停止其任务后重试。',
      'error.unsupportedStorage': '当前会话存储方式不支持彻底删除。',
      'error.invalidRequest': '无效的对话标识。',
      'error.denied': '只有本地所有者可以彻底删除对话。',
    }
    const en = {
      menuAction: 'Delete conversation permanently',
      dialogTitle: 'Delete conversation permanently?',
      dialogDescription: '"{title}" and all of its messages, logs, and search records will be permanently deleted. This cannot be undone.',
      dialogWarning: 'Subagent conversation records, workspace membership, archive and pin state, and associated scheduled tasks are removed as well; running work is stopped first. Shared attachments, exported files, and log copies already uploaded remotely are not removed.',
      untitled: 'Untitled conversation',
      deleting: 'Deleting permanently…',
      confirm: 'Delete permanently',
      cancel: 'Cancel',
      close: 'Close',
      'error.failed': 'Permanent deletion failed. Try again.',
      'error.sessionActive': 'The running conversation could not be stopped. Stop its work and try again.',
      'error.unsupportedStorage': 'The current session storage backend does not support permanent deletion.',
      'error.invalidRequest': 'Invalid conversation identifier.',
      'error.denied': 'Only the local owner can permanently delete conversations.',
    }

    const STYLE_ID = 'dsh-conversation-delete-style'
    const CSS = `
.dsh-conversation-delete-root {
  pointer-events: auto;
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  font-family: inherit;
}
.dsh-conversation-delete-mask {
  position: absolute;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1, color-mix(in srgb, var(--dsw-alias-bg-base) 58%, transparent));
  backdrop-filter: blur(2px);
}
.dsh-conversation-delete-dialog {
  box-sizing: border-box;
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: min(380px, 100%);
  padding: 0 0 24px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-panel, 16px);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent, 0 0 0 1px var(--dsw-alias-border-l1));
  animation: dsh-conversation-delete-enter var(--ds-transition-duration, 160ms) var(--ds-ease-in-out, ease-out);
}
.dsh-conversation-delete-dialog:focus { outline: none; }
.dsh-conversation-delete-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 22px 16px 3px 24px;
}
.dsh-conversation-delete-title {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.dsh-conversation-delete-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.dsh-conversation-delete-close:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
.dsh-conversation-delete-close:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.dsh-conversation-delete-content {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 0 24px;
}
.dsh-conversation-delete-description {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.dsh-conversation-delete-warning {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-conversation-delete-status {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-conversation-delete-error {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
  overflow-wrap: anywhere;
}
.dsh-conversation-delete-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 0 24px;
}
.dsh-conversation-delete-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 14px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  cursor: pointer;
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.dsh-conversation-delete-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-1)); }
.dsh-conversation-delete-button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.dsh-conversation-delete-button:disabled,
.dsh-conversation-delete-close:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.dsh-conversation-delete-button.cancel { border-color: var(--dsw-alias-border-l2); }
.dsh-conversation-delete-button.danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
}
.dsh-conversation-delete-button.danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
}
@keyframes dsh-conversation-delete-enter {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-conversation-delete-dialog { animation: none; }
}
`

    function createObservable(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set: (next) => {
          if (Object.is(value, next)) return
          value = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    function TrashIcon() {
      return h('svg', {
        width: 16,
        height: 16,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M4 7h16' }),
        h('path', { d: 'M9 7V4.8c0-.44.36-.8.8-.8h4.4c.44 0 .8.36.8.8V7' }),
        h('path', { d: 'M6.5 7l.85 11.2c.05.66.6 1.17 1.26 1.17h6.78c.66 0 1.21-.51 1.26-1.17L17.5 7' }),
        h('path', { d: 'M10 11v4.5M14 11v4.5' }),
      )
    }

    function CloseIcon() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        'aria-hidden': true,
      }, h('path', { d: 'M6 6l12 12M18 6L6 18' }))
    }

    function focusableIn(root) {
      if (!root) return []
      return Array.from(root.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter(element => element instanceof HTMLElement && !element.hasAttribute('disabled'))
    }

    function DeleteDialogContent({ request, deleteSession, settleDeleteRequest, t }) {
      const [deleting, setDeleting] = useState(false)
      const [error, setError] = useState(null)
      const dialogRef = useRef(null)
      const deletingRef = useRef(false)
      const settleRef = useRef(settleDeleteRequest)
      settleRef.current = settleDeleteRequest
      deletingRef.current = deleting

      const close = useCallback(() => {
        if (deletingRef.current) return
        settleRef.current()
      }, [])

      useEffect(() => {
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const dialog = dialogRef.current
        if (dialog) dialog.focus()
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (!deletingRef.current) settleRef.current()
            return
          }
          if (event.key !== 'Tab' || !dialog) return
          const focusable = focusableIn(dialog)
          if (focusable.length === 0) {
            event.preventDefault()
            dialog.focus()
            return
          }
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          const active = document.activeElement
          if (event.shiftKey) {
            if (active === first || active === dialog || !dialog.contains(active)) {
              event.preventDefault()
              last.focus()
            }
          } else if (active === last) {
            event.preventDefault()
            first.focus()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          if (previousFocus?.isConnected) previousFocus.focus()
        }
      }, [])

      const confirm = () => {
        if (deletingRef.current) return
        deletingRef.current = true
        setDeleting(true)
        setError(null)
        Promise.resolve()
          .then(() => deleteSession(request.sessionId))
          .then(() => {
            setDeleting(false)
            settleRef.current()
          }, (reason) => {
            setDeleting(false)
            const friendly = reason instanceof Error && reason.friendly === true
            if (!friendly) console.warn('[conversation-delete] deletion failed:', reason)
            setError(friendly ? reason.message : t('error.failed'))
          })
      }

      const titleId = 'dsh-conversation-delete-title'
      const descriptionId = 'dsh-conversation-delete-description'
      const warningId = 'dsh-conversation-delete-warning'
      return createPortal(
        h(React.Fragment, null,
          h('style', { id: STYLE_ID }, CSS),
          h('div', { className: 'dsh-conversation-delete-root', role: 'presentation' },
            h('div', {
              className: 'dsh-conversation-delete-mask',
              'aria-hidden': true,
              onClick: close,
            }),
            h('div', {
              ref: dialogRef,
              className: 'dsh-conversation-delete-dialog',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-labelledby': titleId,
              'aria-describedby': `${descriptionId} ${warningId}`,
              'aria-busy': deleting,
              tabIndex: -1,
            },
              h('div', { className: 'dsh-conversation-delete-header' },
                h('h2', { id: titleId, className: 'dsh-conversation-delete-title' }, t('dialogTitle')),
                h('button', {
                  type: 'button',
                  className: 'dsh-conversation-delete-close',
                  'aria-label': t('close'),
                  disabled: deleting,
                  onClick: close,
                }, h(CloseIcon)),
              ),
              h('div', { className: 'dsh-conversation-delete-content' },
                h('p', { id: descriptionId, className: 'dsh-conversation-delete-description' },
                  t('dialogDescription', { title: request.displayTitle || t('untitled') }),
                ),
                h('p', { id: warningId, className: 'dsh-conversation-delete-warning' }, t('dialogWarning')),
                deleting && h('div', { className: 'dsh-conversation-delete-status', role: 'status' }, t('deleting')),
                error !== null && h('div', { className: 'dsh-conversation-delete-error', role: 'alert' }, error),
              ),
              h('div', { className: 'dsh-conversation-delete-footer' },
                h('button', {
                  type: 'button',
                  className: 'dsh-conversation-delete-button cancel',
                  disabled: deleting,
                  onClick: close,
                }, t('cancel')),
                h('button', {
                  type: 'button',
                  className: 'dsh-conversation-delete-button danger',
                  disabled: deleting,
                  onClick: confirm,
                }, t('confirm')),
              ),
            ),
          ),
        ),
        document.body,
      )
    }

    function DeleteDialog({ useDeleteRequest, deleteSession, settleDeleteRequest, t }) {
      const request = useDeleteRequest(value => value)
      if (request === null) return null
      return h(DeleteDialogContent, {
        key: request.seq,
        request,
        deleteSession,
        settleDeleteRequest,
        t,
      })
    }

    function errorMessageKey(code) {
      switch (code) {
        case 'conversation-delete/session-active': return 'error.sessionActive'
        case 'conversation-delete/unsupported-storage': return 'error.unsupportedStorage'
        case 'conversation-delete/invalid-request': return 'error.invalidRequest'
        case 'remote-access/denied': return 'error.denied'
        default: return undefined
      }
    }

    const inject = ['contextMenus', 'slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'remoteAccess']

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'conversation-delete: dictionaries')
      const t = ctx.locale.bind(NS)
      const requestSource = createObservable(null)
      let requestSeq = 0

      const requestDelete = (sessionId, displayTitle) => {
        requestSource.set({ sessionId, displayTitle, seq: ++requestSeq })
      }
      const settleDeleteRequest = () => {
        requestSource.set(null)
      }

      const deleteSession = async (sessionId) => {
        let workspaceId
        try {
          workspaceId = ctx.workspaces.list.getSnapshot().items
            .find(item => item.sessionIds.includes(sessionId))?.workspaceId
        } catch (error) {
          console.warn('[conversation-delete] could not resolve the conversation workspace:', error)
        }
        const response = await fetch(DELETE_ROUTE, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        })
        let result
        try {
          result = await response.json()
        } catch {
          result = undefined
        }
        const userError = (message, code) => {
          const error = new Error(message)
          error.friendly = true
          if (code !== undefined) error.code = code
          return error
        }
        if (response.status === 403) {
          throw userError(t('error.denied'), 'remote-access/denied')
        }
        if (!response.ok || !result || result.ok !== true) {
          const code = result?.error?.code
          const key = errorMessageKey(code)
          if (key !== undefined) throw userError(t(key), code)
          console.warn('[conversation-delete] Host rejected permanent deletion:', result?.error ?? { status: response.status })
          throw userError(t('error.failed'), code)
        }

        try {
          await ctx.sessions.refresh()
        } catch (error) {
          console.warn('[conversation-delete] session list refresh failed:', error)
        }

        let wasMainView = false
        try {
          const removedIds = Array.isArray(result.value?.deletedSessionIds)
            ? result.value.deletedSessionIds
            : [sessionId]
          const inspected = new Set([sessionId, ...removedIds])
          for (const id of inspected) {
            const retainedBy = ctx.sessions.retainInfo(id).getSnapshot().retainedBy
            if ((retainedBy?.mainView ?? 0) > 0) {
              wasMainView = true
              break
            }
          }
        } catch (error) {
          console.warn('[conversation-delete] could not inspect main-view retention:', error)
        }
        if (wasMainView) {
          let targetWorkspaceId = workspaceId
          if (targetWorkspaceId !== undefined) {
            try {
              const items = ctx.workspaces.list.getSnapshot().items
              if (!items.some(item => item.workspaceId === targetWorkspaceId)) targetWorkspaceId = undefined
            } catch {
              targetWorkspaceId = undefined
            }
          }
          try {
            ctx.uiWorkspace.startSession(targetWorkspaceId)
          } catch (error) {
            console.warn('[conversation-delete] navigation after permanent deletion failed:', error)
          }
        }
        return result.value
      }

      ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
        name: 'contextMenu.icon',
        key: 'conversation-delete.trash',
      }, TrashIcon))

      ctx.effect(() => ctx.contextMenus.register({
        id: 'conversation-delete.delete',
        target: 'session',
        order: 700,
        observe: ({ sessionId }) => [
          ctx.remoteAccess.source('session', sessionId, 'conversation-delete/delete'),
          ctx.locale,
        ],
        resolve: ({ sessionId, displayTitle }) => {
          const allowed = ctx.remoteAccess
            .source('session', sessionId, 'conversation-delete/delete')
            .getSnapshot()
          if (!allowed) return []
          return [{
            id: 'delete',
            label: t('menuAction'),
            icon: { key: 'conversation-delete.trash' },
            danger: true,
            separatorBefore: true,
            afterContent: true,
            run: () => { requestDelete(sessionId, displayTitle) },
          }]
        },
      }), 'conversation-delete: session menu action')

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'conversation-delete.dialog',
        order: 1000,
        locale: NS,
        inject: () => ({
          hooks: { deleteRequest: requestSource },
          deleteSession,
          settleDeleteRequest,
        }),
      }, DeleteDialog))
    }

    return { inject, apply }
  },
})
