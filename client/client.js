// 「测试工程」的界面半：左侧导航「测试工程配置」页（上方通用规则，下方知识库）、
// 会话内的只读面板。
//
// 数据读写都走 Host 半提供的同源 HTTP 接口（/api/test-engineering-sections/*），
// 组件里不缓存长期状态，只保留展开行、草稿等视图状态。

window.__ModuleLoader__.load({
  id: 'dsh-test-engineering-preset',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Host 接口前缀，与 lib/index.js 中的 ROUTE 保持一致。 */
    const API = '/api/test-engineering-sections'
    /** 知识库接口前缀，与 lib/index.js 中的 KNOWLEDGE_ROUTE 保持一致。 */
    const API_KNOWLEDGE = '/api/test-engineering-knowledge'
    /** 插件页与会话面板各用一份通道缓存，互不覆盖；知识库单独一个通道。 */
    const pluginChannel = createChannel(API)
    const sessionChannel = createChannel(API)
    const knowledgeChannel = createChannel(API_KNOWLEDGE)

    // ------------------------------------------------------------------
    // 数据通道
    // ------------------------------------------------------------------

/**
     * 建一个数据通道：同一个 API 前缀下的读取、写入与订阅状态。
     * @param api 接口前缀，例如 /api/test-engineering-sections。
     */
    function createChannel(api) {
      return { api, data: null, error: null, listeners: new Set(), started: false, sessionId: null }
    }

    function emit(channel) {
      channel.listeners.forEach((listener) => listener())
    }

    /** 拉取接口快照；失败只记录错误，界面继续显示上一次的数据。 */
    async function refresh(channel, sessionId) {
      try {
        const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
        const response = await fetch(`${channel.api}/state${query}`, { headers: { accept: 'application/json' } })
        const payload = await response.json()
        if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
        channel.data = payload
        channel.error = payload.error || null
      } catch (error) {
        channel.error = error instanceof Error ? error.message : String(error)
      }
      channel.sessionId = sessionId ?? null
      emit(channel)
    }

    /**
     * 写入操作；成功后用返回的快照覆盖缓存，避免二次请求。
     * 接口返回什么就合并什么：通用规则返回 sections/selectedIds，知识库返回 entries/updatedAt。
     */
    async function post(channel, sessionId, action, body) {
      const response = await fetch(`${channel.api}/${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, ...body }),
      })
      const payload = await response.json()
      if (!response.ok || payload.ok === false) throw new Error(payload.error || `HTTP ${response.status}`)
      channel.data = { ...(channel.data || {}), ...payload, error: payload.error || null }
      channel.error = payload.error || null
      emit(channel)
      return payload
    }

    /** 订阅通道；第一次挂载时拉一次数据。 */
    function useChannel(channel, sessionId) {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const listener = () => force((n) => n + 1)
        channel.listeners.add(listener)
        const changed = channel.sessionId !== (sessionId ?? null)
        if (!channel.started || changed) {
          channel.started = true
          refresh(channel, sessionId)
        }
        return () => {
          channel.listeners.delete(listener)
        }
      }, [sessionId])
      return channel
    }

    // ------------------------------------------------------------------
    // 会话面板的开合状态（按钮与浮层是两个 slot，需要模块级共享）
    // ------------------------------------------------------------------

    const overlay = { open: false, listeners: new Set() }
    function setOverlayOpen(open) {
      if (overlay.open === open) return
      overlay.open = open
      overlay.listeners.forEach((listener) => listener())
    }
    function useOverlayOpen() {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const listener = () => force((n) => n + 1)
        overlay.listeners.add(listener)
        return () => {
          overlay.listeners.delete(listener)
        }
      }, [])
      return overlay.open
    }

    // ------------------------------------------------------------------
    // 基础控件
    // ------------------------------------------------------------------

    /** 开关：role=switch，点击不冒泡到行主体。 */
    function Switch({ checked, disabled, onToggle, label }) {
      return h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          'aria-label': label,
          disabled: disabled || undefined,
          className: `tac-switch${checked ? ' is-on' : ''}`,
          onClick: (event) => {
            event.stopPropagation()
            onToggle(!checked)
          },
        },
        h('span', { className: 'tac-switch-knob' }),
      )
    }

    /** 六点拖拽手柄。 */
    function Grip() {
      const dots = []
      for (let row = 0; row < 3; row += 1) {
        for (let column = 0; column < 2; column += 1) {
          dots.push(h('circle', { key: `${row}-${column}`, cx: 3 + column * 6, cy: 3 + row * 6, r: 1.4 }))
        }
      }
      return h('svg', { className: 'tac-grip', viewBox: '0 0 12 18', width: 10, height: 15, 'aria-hidden': true }, dots)
    }

    /** 文件图标：一张折角的纸。 */
    function FileIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 14,
          height: 14,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M4 1.5h5l3 3v10H4z' }),
        h('path', { d: 'M9 1.5v3h3' }),
      )
    }

    /** 目录图标：一个打开的文件夹。 */
    function FolderIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 14,
          height: 14,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M1.5 4.5h4l1.2 1.5h7.8v7.5h-13z' }),
      )
    }

    /** 内容预览：取第一行并压成一行，作为折叠态的摘要。 */
    function previewOf(content) {
      const line = String(content || '').split('\n').find((item) => item.trim()) || ''
      return line.trim()
    }

    // ------------------------------------------------------------------
    // 左侧导航图标（sidebar.panellist）
    // ------------------------------------------------------------------

    /**
     * 导航图标：书本 + 书签，表示知识库。
     * sidebar.panellist 只渲染图标，行标题由注册时的 label 提供。
     */
    function PanelIcon({ size, active }) {
      const edge = size || 20
      return h(
        'svg',
        {
          className: `tac-nav-icon${active ? ' is-active' : ''}`,
          width: edge,
          height: edge,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M4.5 19.5V6.5A2.5 2.5 0 0 1 7 4h12.5v15.5H7a2.5 2.5 0 0 0 0 5' }),
        h('path', { d: 'M4.5 19.5A2.5 2.5 0 0 1 7 17h12.5' }),
        h('path', { d: 'M9 4v6l2-1.5L13 10V4' }),
      )
    }

    // ------------------------------------------------------------------
    // 模型下拉（自动复盘设置用）
    // ------------------------------------------------------------------

    /**
     * 模型选择器：输入框本身即搜索框，下拉平铺 provider/model 列表。
     * 选中值形如 { provider, model }；置空表示「跟随当前会话」。
     * 也允许直接手写 provider/model 回车采用，目录取不到时不至于没法选。
     * 模型目录由知识库页读取；展开时可以重试上一次失败的请求。
     */
    function ModelPicker({ value, groups, loading, failed, onOpen, onRetry, onChange }) {
      const [open, setOpen] = React.useState(false)
      // null 表示没在编辑，输入框回显当前选中值。
      const [text, setText] = React.useState(null)
      const rootRef = React.useRef(null)

      // 点面板外或按 Esc 关闭，并丢弃没提交的输入。
      React.useEffect(() => {
        if (!open) return undefined
        const close = () => {
          setOpen(false)
          setText(null)
        }
        const onPointerDown = (event) => {
          if (rootRef.current && rootRef.current.contains(event.target)) return
          close()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') close()
        }
        document.addEventListener('mousedown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      const selected = Boolean(value && value.provider && value.model)
      const current = selected ? `${value.provider}/${value.model}` : ''
      const keyword = (text ?? '').trim().toLowerCase()

      // 目录按 provider 分组返回，下拉里平铺成 provider/model 行，和会话里的模型选择一致。
      const flat = []
      for (const group of groups || []) {
        for (const model of group.models) flat.push({ provider: group.id, id: model.id, label: `${group.id}/${model.id}` })
      }
      const matched = keyword ? flat.filter((item) => item.label.toLowerCase().includes(keyword)) : flat

      /** 采用一个模型；provider 为空表示重置成「跟随当前会话」。 */
      const choose = (next) => {
        onChange(next)
        setOpen(false)
        setText(null)
      }

      /** 回车提交：手写的 provider/model 也算数，不依赖目录是否取到。 */
      const commitText = () => {
        const raw = (text ?? '').trim()
        if (!raw) {
          choose({ provider: '', model: '' })
          return
        }
        const index = raw.indexOf('/')
        if (index > 0 && index < raw.length - 1) {
          choose({ provider: raw.slice(0, index).trim(), model: raw.slice(index + 1).trim() })
          return
        }
        const first = matched[0]
        if (first) choose({ provider: first.provider, model: first.id })
      }

      return h(
        'div',
        { className: 'tac-model', ref: rootRef },
        h('input', {
          className: 'tac-model-input',
          value: open ? (text ?? '') : current || '跟随当前会话',
          placeholder: '搜索或输入 provider/model',
          title: current || '跟随当前会话',
          onFocus: () => {
            if (open) return
            setOpen(true)
            setText(current)
            onOpen?.()
          },
          onChange: (event) => {
            setText(event.target.value)
            if (!open) setOpen(true)
          },
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            commitText()
          },
        }),
        open &&
          h(
            'div',
            { className: 'tac-model-pop' },
            h(
              'button',
              {
                type: 'button',
                className: `tac-model-item${selected ? '' : ' is-active'}`,
                onClick: () => choose({ provider: '', model: '' }),
              },
              '跟随当前会话',
              h(
                'span',
                { className: 'tac-model-tags' },
                h('span', { className: 'tac-model-note' }, '默认'),
                !selected && h('span', { className: 'tac-model-check' }, '✓'),
              ),
            ),
            loading
              ? h('div', { className: 'tac-model-state' }, '正在加载模型目录…')
              : failed
                ? h(
                    'div',
                    { className: 'tac-model-state' },
                    '模型目录加载失败',
                    h('button', { type: 'button', className: 'tac-model-retry', onClick: () => onRetry?.() }, '重试'),
                  )
                : !matched.length &&
                  h(
                    'div',
                    { className: 'tac-model-state' },
                    groups && groups.length ? '没有匹配的模型' : '未发现可用模型（可直接输入 provider/model 回车）',
                  ),
            matched.map((item) => {
              const active = Boolean(selected && value.provider === item.provider && value.model === item.id)
              return h(
                'button',
                {
                  key: item.label,
                  type: 'button',
                  className: `tac-model-item${active ? ' is-active' : ''}`,
                  onClick: () => choose({ provider: item.provider, model: item.id }),
                },
                item.label,
                active && h('span', { className: 'tac-model-check' }, '✓'),
              )
            }),
          ),
      )
    }

    /**
     * 思考强度下拉：可选档位由所选模型的元数据决定（llm 的 model.reasoning.efforts），
     * 不同模型不一样，所以这里只渲染父组件算好的 options。
     * value 为空表示不指定强度，用会话 / 模型自带默认。
     */
    function EffortPicker({ value, options, state, partial, onRetry, onChange }) {
      const [open, setOpen] = React.useState(false)
      const rootRef = React.useRef(null)

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (rootRef.current && rootRef.current.contains(event.target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('mousedown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      const active = options.find((item) => item.value === (value || ''))
      // 能力加载中或服务暂不可用时也显示已保存的 ID，不把它冒充成默认档位。
      const label = active?.label || value || options[0].label
      const hint = state === 'loading' ? '正在读取可选档位…'
        : state === 'error' ? '未能读取思考强度。'
        : partial ? '部分模型的档位未能读取。'
        : state === 'unlisted' ? '目录未列出这个模型，无法确认它的档位。'
        : options.length === 1 ? '没有可配置的思考档位。'
        : !active && value ? '已保存的档位不在当前列表中。' : ''

      return h(
        'div',
        { className: 'tac-model tac-model-effort', ref: rootRef },
        h(
          'button',
          {
            type: 'button',
            className: 'tac-model-trigger',
            title: `思考强度：${label}`,
            'aria-label': `思考强度：${label}`,
            'aria-expanded': open,
            onClick: () => setOpen(!open),
          },
          h('span', { className: 'tac-model-trigger-label' }, `思考强度：${label}`),
          h('span', { className: 'tac-model-caret', 'aria-hidden': true }, '⌄'),
        ),
        open &&
          h(
            'div',
            { className: 'tac-model-pop', role: 'group', 'aria-label': '思考强度选项' },
            options.map((item) => {
              const isActive = (value || '') === item.value
              return h(
                'button',
                {
                  key: item.value,
                  type: 'button',
                  'aria-pressed': isActive,
                  className: `tac-model-item${isActive ? ' is-active' : ''}`,
                  onClick: () => {
                    onChange(item.value)
                    setOpen(false)
                  },
                },
                item.label,
                isActive && h('span', { className: 'tac-model-check', 'aria-hidden': true }, '✓'),
              )
            }),
            hint && h('div', { className: 'tac-model-state', role: 'status' }, hint,
              (state === 'error' || state === 'unlisted' || partial) && h('button', { type: 'button', className: 'tac-model-retry', onClick: onRetry }, '重试')),
          ),
      )
    }

    // ------------------------------------------------------------------
    // 主面板页面（main，与 sidebar.panellist 的 id 对应）
    // ------------------------------------------------------------------

    function PluginPage(props) {
      // main 面板不传 view；插件详情页的卡片视图传 'summary' 或 'page'。
      const isPage = props.view === undefined
      const channel = useChannel(pluginChannel, null)
      const knowledge = useChannel(knowledgeChannel, null)
      const data = channel.data
      const sections = data?.sections || []
      const selected = new Set(data?.selectedIds || [])
      const knowledgeEntries = knowledge.data?.entries || []

      const [editingId, setEditingId] = React.useState(null)
      const [draft, setDraft] = React.useState({ title: '', content: '' })
      const [confirmId, setConfirmId] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [failure, setFailure] = React.useState(null)
      const [dragId, setDragId] = React.useState(null)
      const [dropIndex, setDropIndex] = React.useState(null)

      // summary 视图只渲染一行摘要。
      if (props.view === 'summary') {
        if (!data) return h('span', { className: 'tac-summary' }, '通用规则 · 知识库')
        return h(
          'span',
          { className: 'tac-summary' },
          `通用规则 ${sections.length} 节 · 知识库 ${knowledgeEntries.length} 条`,
        )
      }

      const commit = async (nextSections) => {
        setSaving(true)
        setFailure(null)
        try {
          await post(pluginChannel, null, 'sections', { sections: nextSections })
          return true
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error))
          return false
        } finally {
          setSaving(false)
        }
      }

      const startEdit = (section) => {
        setEditingId(section.id)
        setDraft({ title: section.title, content: section.content })
      }

      const startCreate = () => {
        setEditingId('new')
        setDraft({ title: '', content: '' })
      }

      const cancelEdit = () => {
        setEditingId(null)
        setDraft({ title: '', content: '' })
      }

      const saveEdit = async () => {
        const title = draft.title.trim()
        const content = draft.content.trim()
        if (!title || !content) return
        let next
        if (editingId === 'new') {
          next = [
            ...sections,
            { id: `new-${Date.now()}`, title, content, enabled: true, order: sections.length },
          ]
        } else {
          next = sections.map((section) =>
            section.id === editingId ? { ...section, title, content } : section,
          )
        }
        if (await commit(next)) cancelEdit()
      }

      const toggle = async (section, enabled) => {
        await commit(sections.map((item) => (item.id === section.id ? { ...item, enabled } : item)))
      }

      const remove = async (section) => {
        setConfirmId(null)
        await commit(sections.filter((item) => item.id !== section.id))
      }

      const move = async (id, targetIndex) => {
        const from = sections.findIndex((section) => section.id === id)
        if (from < 0) return
        const next = sections.slice()
        const [item] = next.splice(from, 1)
        const index = from < targetIndex ? targetIndex - 1 : targetIndex
        next.splice(Math.max(0, Math.min(next.length, index)), 0, item)
        await commit(next.map((section, position) => ({ ...section, order: position })))
      }

      // 键盘操作：Esc 取消编辑、Ctrl/⌘+Enter 保存。
      const onEditorKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          cancelEdit()
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          saveEdit()
        }
      }

      const editor = (id) =>
        h(
          'div',
          { className: 'tac-editor', key: `editor-${id}` },
          h('input', {
            className: 'tac-input',
            value: draft.title,
            maxLength: 40,
            placeholder: '标题',
            autoFocus: true,
            onChange: (event) => setDraft({ ...draft, title: event.target.value }),
            onKeyDown: onEditorKeyDown,
          }),
          h('textarea', {
            className: 'tac-textarea',
            value: draft.content,
            maxLength: 4000,
            rows: 6,
            placeholder: '内容',
            onChange: (event) => setDraft({ ...draft, content: event.target.value }),
            onKeyDown: onEditorKeyDown,
          }),
          h(
            'div',
            { className: 'tac-editor-foot' },
            h(
              'div',
              { className: 'tac-editor-actions' },
              id !== 'new' && h(
                'button',
                {
                  type: 'button',
                  className: 'tac-link is-danger',
                  onClick: () => setConfirmId(id),
                },
                '删除',
              ),
              h(
                'button',
                { type: 'button', className: 'tac-btn', onClick: cancelEdit },
                '取消',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'tac-btn is-primary',
                  disabled: saving || !draft.title.trim() || !draft.content.trim(),
                  onClick: saveEdit,
                },
                id === 'new' ? '添加' : '保存',
              ),
            ),
          ),
        )

      const row = (section, index) => {
        const expanded = editingId === section.id
        const dragging = dragId === section.id
        return h(
          'div',
          {
            key: section.id,
            className: `tac-row${dragging ? ' is-dragging' : ''}${dropIndex === index ? ' is-drop' : ''}`,
            onDragOver: (event) => {
              if (!dragId) return
              event.preventDefault()
              setDropIndex(index)
            },
            onDrop: (event) => {
              event.preventDefault()
              const id = dragId
              setDragId(null)
              setDropIndex(null)
              if (id) move(id, index)
            },
            onClick: () => (expanded ? cancelEdit() : startEdit(section)),
          },
          h(
            'span',
            {
              className: 'tac-grip-wrap',
              draggable: true,
              tabIndex: 0,
              title: '拖动排序',
              onClick: (event) => event.stopPropagation(),
              onDragStart: (event) => {
                setDragId(section.id)
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', section.id)
              },
              onDragEnd: () => {
                setDragId(null)
                setDropIndex(null)
              },
              onKeyDown: (event) => {
                if (!event.altKey) return
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  move(section.id, Math.max(0, index - 1))
                } else if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  move(section.id, Math.min(sections.length, index + 2))
                }
              },
            },
            h(Grip, null),
          ),
          h(
            'div',
            { className: 'tac-row-main' },
            h('div', { className: 'tac-row-title' }, section.title),
            h('div', { className: 'tac-row-preview' }, previewOf(section.content)),
          ),
          h(Switch, {
            checked: section.enabled,
            disabled: saving,
            label: `${section.title} 启用`,
            onToggle: (next) => toggle(section, next),
          }),
        )
      }

      const list = []
      sections.forEach((section, index) => {
        list.push(row(section, index))
        if (editingId === section.id) list.push(editor(section.id))
      })
      if (editingId === 'new') list.unshift(editor('new'))

      const confirmSection = sections.find((section) => section.id === confirmId)

      return h(
        'div',
        { className: `tac-page${isPage ? ' is-page' : ''}` },
        h('style', null, CSS),
        isPage &&
          h(
            'div',
            { className: 'tac-page-head' },
            h('h1', { className: 'tac-page-title' }, '测试工程配置'),
            h(
              'p',
              { className: 'tac-page-sub' },
              '通用规则常驻注入；知识库按索引注入，测试中验证过的入口、坑与口径会写回这里。',
            ),
          ),
        h(
          'section',
          { className: 'tac-section', 'aria-labelledby': 'tac-rules-heading' },
          h(
            'div',
            { className: 'tac-header' },
            h('h2', { className: 'tac-header-title', id: 'tac-rules-heading' }, '通用规则'),
            h(
              'div',
              { className: 'tac-header-side' },
              h('span', { className: 'tac-count' }, `共 ${sections.length} 节 · ${selected.size} 节生效`),
              h('button', { type: 'button', className: 'tac-link', onClick: startCreate }, '＋ 新增小节'),
            ),
          ),
          failure && h('div', { className: 'tac-failure' }, failure),
          channel.error && h('div', { className: 'tac-failure' }, channel.error),
          !sections.length && editingId !== 'new'
            ? h(
                'div',
                { className: 'tac-empty' },
                h('div', { className: 'tac-empty-icon' }),
                h('div', { className: 'tac-empty-title' }, '还没有任何小节'),
                h(
                  'button',
                  { type: 'button', className: 'tac-btn is-primary tac-empty-add', onClick: startCreate },
                  '新增小节',
                ),
              )
            : h('div', { className: 'tac-list' }, list),
          confirmSection &&
            h(
              'div',
              { className: 'tac-confirm-mask', onClick: () => setConfirmId(null) },
              h(
                'div',
                { className: 'tac-confirm', onClick: (event) => event.stopPropagation() },
                h('div', { className: 'tac-confirm-title' }, '删除小节？'),
                h('div', { className: 'tac-confirm-text' }, confirmSection.title),
                h(
                  'div',
                  { className: 'tac-confirm-actions' },
                  h('button', { type: 'button', className: 'tac-btn', onClick: () => setConfirmId(null) }, '取消'),
                  h(
                    'button',
                    { type: 'button', className: 'tac-btn is-primary', onClick: () => remove(confirmSection) },
                    '删除',
                  ),
                ),
              ),
            ),
        ),
        h(KnowledgePanel, { channel: knowledge, readCatalog: props.readCatalog }),
      )
    }

    // ------------------------------------------------------------------
    // 知识库面板（配置页下半部分，与通用规则同时展示）
    // ------------------------------------------------------------------

    /**
     * 知识库列表与编辑器。
     * 数据由 PluginPage 的 knowledge 通道提供；每次改动整份提交，
     * 与 agent 侧的 test_knowledge 工具共用 Host 端同一份存储。
     */
    function KnowledgePanel({ channel, readCatalog }) {
      const data = channel.data
      const entries = data?.entries || []
      const categories = data?.categories || []
      const platforms = data?.platforms || []

      const [editingId, setEditingId] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [confirmId, setConfirmId] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [failure, setFailure] = React.useState(null)
      const [keyword, setKeyword] = React.useState('')
      const [platformFilter, setPlatformFilter] = React.useState('')
      const [categoryFilter, setCategoryFilter] = React.useState('')
      const [importing, setImporting] = React.useState(false)
      const [importText, setImportText] = React.useState('')
      // 自动复盘设置草稿：null 表示还没改过，直接显示服务器值。
      const [auto, setAuto] = React.useState(null)
      const [autoSaving, setAutoSaving] = React.useState(false)
      const [lastSaved, setLastSaved] = React.useState(null)
      // 与会话选择器共用原生目录：只有这里的 models[].reasoning 来自精确模型能力。
      const [catalog, setCatalog] = React.useState({ status: 'loading', groups: [], failures: [] })
      const [catalogRevision, setCatalogRevision] = React.useState(0)
      const reloadCatalog = () => setCatalogRevision((revision) => revision + 1)
      React.useEffect(() => {
        let current = true
        setCatalog((previous) => ({ ...previous, status: 'loading' }))
        const timer = setTimeout(() => {
          current = false
          setCatalog((previous) => ({ ...previous, status: 'error' }))
        }, 8000)
        Promise.resolve().then(readCatalog).then((response) => {
          if (!response.ok) throw new Error(response.error.message)
          if (current) setCatalog({ status: 'ready', groups: response.value.groups, failures: response.value.failures })
        }).catch(() => {
          if (current) setCatalog((previous) => ({ ...previous, status: 'error' }))
        }).finally(() => clearTimeout(timer))
        // 超时、重试、离开配置页后，旧请求不得覆盖新结果或选中的档位。
        return () => { current = false; clearTimeout(timer) }
      }, [readCatalog, catalogRevision])
      // 文件树的折叠状态：key 形如 platform:小程序、category:小程序/环境能力。
      const [collapsed, setCollapsed] = React.useState({})
      // 拖拽：drag 记录拖动对象（文件 / 分类 / 平台），dropTarget 记录高亮的落点。
      const [drag, setDrag] = React.useState(null)
      const [dropTarget, setDropTarget] = React.useState(null)

      /** 整份提交；成功后通道用新快照刷新界面，与通用规则面板同一套写入方式。 */
      const commit = async (next) => {
        setSaving(true)
        setFailure(null)
        try {
          await post(channel, null, 'entries', { entries: next })
          return true
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error))
          return false
        } finally {
          setSaving(false)
        }
      }

      /** 当前显示的自动复盘设置：本地草稿优先，否则用服务器返回的值。 */
      const autoValue = auto || data?.settings || {}

      // 思考强度档位跟着模型走：指定了模型就只列它的档位；跟随会话时用所有模型的并集，
      // 真正调用时若会话模型不支持所选档位，后台会退回模型默认重试，不会整轮失败。
      const pinned = Boolean(autoValue.provider && autoValue.model)
      const providerGroup = pinned ? catalog.groups.find((group) => group.id === autoValue.provider) : undefined
      const exactModel = providerGroup?.models.find((model) => model.id === autoValue.model)
      const effortOptions = [{ value: '', label: pinned ? '模型默认' : '跟随会话' }]
      const seenEfforts = new Set()
      for (const model of pinned ? (exactModel ? [exactModel] : []) : catalog.groups.flatMap((group) => group.models)) {
        for (const { id, name } of model.reasoning?.efforts || []) {
          if (seenEfforts.has(id)) continue
          seenEfforts.add(id)
          effortOptions.push({ value: id, label: name })
        }
      }
      const partial = catalog.failures.some((failure) => !pinned || failure.id === autoValue.provider)
      const effortState = catalog.status === 'ready' && pinned && !exactModel && !partial ? 'unlisted' : catalog.status

      /** 保存自动复盘设置：模型/强度留空表示跟随当前会话或模型默认。 */
      const saveAuto = async () => {
        const submitted = autoValue
        setAutoSaving(true)
        setLastSaved(null)
        try {
          // 保存独立于目录请求；保存期间继续编辑时，不用先前请求的响应覆盖新草稿。
          const payload = await post(channel, null, 'settings', { settings: submitted })
          if (payload.settings) setAuto((draft) => !draft || draft === submitted ? payload.settings : draft)
          setLastSaved(payload.settings)
          setFailure(null)
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error))
        } finally {
          setAutoSaving(false)
        }
      }

      /** 修改自动复盘设置的某个字段。 */
      const patchAuto = (patch) => setAuto({ ...autoValue, ...patch })

      /** 新建草稿：平台/分类取当前枚举的第一项，避免提交时被回落成默认值。 */
      const startCreate = () => {
        setEditingId('new')
        setDraft({
          title: '',
          summary: '',
          content: '',
          category: categories[0] || '其他',
          platform: platforms[0] || '通用',
          tagsText: '',
          enabled: true,
        })
      }

      const startEdit = (entry) => {
        setEditingId(entry.id)
        setDraft({
          title: entry.title,
          summary: entry.summary,
          content: entry.content,
          category: entry.category,
          platform: entry.platform,
          tagsText: entry.tags.join('，'),
          enabled: entry.enabled,
        })
      }

      const cancelEdit = () => {
        setEditingId(null)
        setDraft(null)
      }

      const saveDraft = async () => {
        if (!draft) return
        const title = draft.title.trim()
        const content = draft.content.trim()
        if (!title || !content) return
        // 标签输入允许中英文逗号或空格分隔，最多保留 8 个，与 Host 端上限一致。
        const tags = draft.tagsText
          .split(/[，,\s]+/)
          .map((tag) => tag.trim())
          .filter(Boolean)
          .slice(0, 8)
        if (editingId === 'new') {
          const next = [
            ...entries,
            {
              id: `k-new-${Date.now().toString(36)}`,
              title,
              summary: draft.summary.trim(),
              content,
              category: draft.category,
              platform: draft.platform,
              tags,
              enabled: draft.enabled,
              source: 'user',
              order: entries.length,
            },
          ]
          if (await commit(next)) cancelEdit()
          return
        }
        const next = entries.map((entry) =>
          entry.id === editingId
            ? {
                ...entry,
                title,
                summary: draft.summary.trim(),
                content,
                category: draft.category,
                platform: draft.platform,
                tags,
                enabled: draft.enabled,
                updatedAt: new Date().toISOString(),
              }
            : entry,
        )
        if (await commit(next)) cancelEdit()
      }

      const toggle = async (entry, enabled) => {
        await commit(entries.map((item) => (item.id === entry.id ? { ...item, enabled } : item)))
      }

      const remove = async (entry) => {
        setConfirmId(null)
        await commit(entries.filter((item) => item.id !== entry.id))
      }

      /** 折叠/展开一个目录。 */
      const toggleDir = (key) => setCollapsed({ ...collapsed, [key]: !collapsed[key] })

      /**
       * 把条目移到另一个文件前面：同时改成目标文件的平台与分类。
       * 顺序以 entries 数组为准，保存时重排 order。
       */
      const moveToFile = async (id, target) => {
        const dragged = entries.find((entry) => entry.id === id)
        if (!dragged || dragged.id === target.id) return
        const next = entries.filter((entry) => entry.id !== id)
        const at = next.findIndex((entry) => entry.id === target.id)
        const moved = { ...dragged, platform: target.platform, category: target.category }
        next.splice(at < 0 ? next.length : at, 0, moved)
        await commit(next.map((entry, position) => ({ ...entry, order: position })))
      }

      /** 把一个条目移入指定平台/分类的目录末尾。 */
      const moveToDir = async (id, platform, category) => {
        const dragged = entries.find((entry) => entry.id === id)
        if (!dragged) return
        if (dragged.platform === platform && dragged.category === category) return
        const next = entries.filter((entry) => entry.id !== id)
        // 插到该分组最后一个条目之后；分组为空时放到末尾，重建树时按新分组归位。
        let last = -1
        next.forEach((entry, index) => {
          if (entry.platform === platform && entry.category === category) last = index
        })
        const moved = { ...dragged, platform, category }
        next.splice(last < 0 ? next.length : last + 1, 0, moved)
        await commit(next.map((entry, position) => ({ ...entry, order: position })))
      }

      /** 把一组条目插到指定平台的末尾（调用方已改好 platform）。 */
      const insertAtPlatformEnd = (rest, moved, platform) => {
        let last = -1
        rest.forEach((entry, index) => {
          if (entry.platform === platform) last = index
        })
        rest.splice(last < 0 ? rest.length : last + 1, 0, ...moved)
        return rest
      }

      /** 拖动平台目录：只调整平台的先后顺序，不改变条目的平台归属。 */
      const movePlatformBefore = async (sourcePlatform, targetPlatform) => {
        if (!sourcePlatform || !targetPlatform || sourcePlatform === targetPlatform) return
        const moving = entries.filter((entry) => entry.platform === sourcePlatform)
        if (!moving.length) return
        const rest = entries.filter((entry) => entry.platform !== sourcePlatform)
        const at = rest.findIndex((entry) => entry.platform === targetPlatform)
        rest.splice(at < 0 ? rest.length : at, 0, ...moving)
        await commit(rest.map((entry, position) => ({ ...entry, order: position })))
      }

      /** 拖动分类目录：同平台内调整顺序；跨平台时整组移到目标平台，分类名保持不变。 */
      const moveCategoryBefore = async (sourcePlatform, sourceCategory, targetPlatform, targetCategory) => {
        if (!sourcePlatform || !sourceCategory) return
        if (sourcePlatform === targetPlatform && sourceCategory === targetCategory) return
        const moving = entries.filter((entry) => entry.platform === sourcePlatform && entry.category === sourceCategory)
        if (!moving.length) return
        const rest = entries.filter((entry) => !(entry.platform === sourcePlatform && entry.category === sourceCategory))
        const at = rest.findIndex((entry) => entry.platform === targetPlatform && entry.category === targetCategory)
        const moved = moving.map((entry) => ({ ...entry, platform: targetPlatform }))
        rest.splice(at < 0 ? rest.length : at, 0, ...moved)
        await commit(rest.map((entry, position) => ({ ...entry, order: position })))
      }

      /** 把文件移到指定平台的末尾（分类保持不变）。 */
      const moveFileToPlatform = async (id, platform) => {
        const dragged = entries.find((entry) => entry.id === id)
        if (!dragged || dragged.platform === platform) return
        const rest = entries.filter((entry) => entry.id !== id)
        insertAtPlatformEnd(rest, [{ ...dragged, platform }], platform)
        await commit(rest.map((entry, position) => ({ ...entry, order: position })))
      }

      /** 把整个分类移到指定平台的末尾。 */
      const moveCategoryToPlatformEnd = async (sourcePlatform, sourceCategory, platform) => {
        if (!sourcePlatform || !sourceCategory) return
        if (sourcePlatform === platform) return
        const moving = entries.filter((entry) => entry.platform === sourcePlatform && entry.category === sourceCategory)
        if (!moving.length) return
        const rest = entries.filter((entry) => !(entry.platform === sourcePlatform && entry.category === sourceCategory))
        insertAtPlatformEnd(rest, moving.map((entry) => ({ ...entry, platform })), platform)
        await commit(rest.map((entry, position) => ({ ...entry, order: position })))
      }

      // 关键字 + 平台 + 分类三重筛选；正文参与匹配，便于按命令名或接口名找条目。
      const keywordLower = keyword.trim().toLowerCase()
      const visible = entries.filter((entry) => {
        if (platformFilter && entry.platform !== platformFilter) return false
        if (categoryFilter && entry.category !== categoryFilter) return false
        if (!keywordLower) return true
        const haystack = `${entry.title}\n${entry.summary}\n${entry.content}\n${entry.tags.join(' ')}`.toLowerCase()
        return haystack.includes(keywordLower)
      })

      /** 导出为 JSON 文件，便于备份或在另一台机器导入。 */
      const exportJson = () => {
        const blob = new Blob([JSON.stringify({ version: 1, entries }, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `test-engineering-knowledge-${new Date().toISOString().slice(0, 10)}.json`
        anchor.click()
        URL.revokeObjectURL(url)
      }

      /**
       * 解析导入文本。
       * JSON 形态接受 { entries: [...] } 或直接数组；文本形态按二、三级标题切分，
       * 标题作为条目名、段落作为正文，便于把已有笔记整段搬进来。
       * @returns 待追加的条目字段数组；解析不出内容时返回空数组，由调用方提示。
       */
      const parseImport = (text) => {
        const source = String(text || '').trim()
        if (!source) return []
        if (source.startsWith('{') || source.startsWith('[')) {
          const parsed = JSON.parse(source)
          const list = Array.isArray(parsed) ? parsed : parsed.entries
          return Array.isArray(list) ? list : []
        }
        const chunks = []
        let current = null
        for (const line of source.split(/\r?\n/)) {
          const match = /^#{2,3}\s+(.+?)\s*$/.exec(line)
          if (match) {
            if (current) chunks.push(current)
            current = { title: match[1], lines: [] }
          } else if (current) {
            current.lines.push(line)
          }
        }
        if (current) chunks.push(current)
        if (!chunks.length) return [{ title: '导入内容', content: source }]
        return chunks
          .map((chunk) => ({ title: chunk.title, content: chunk.lines.join('\n').trim() }))
          .filter((entry) => entry.title && entry.content)
      }

      const runImport = async () => {
        let parsed
        try {
          parsed = parseImport(importText)
        } catch (error) {
          setFailure(`导入内容解析失败：${error instanceof Error ? error.message : String(error)}`)
          return
        }
        const usable = parsed.filter((entry) => entry && entry.title && entry.content)
        if (!usable.length) {
          setFailure('没有解析到可导入的条目；JSON 需要包含 entries 数组，Markdown 需要二级或三级标题')
          return
        }
        if (usable.length > 60) {
          setFailure(`一次最多导入 60 条（当前 ${usable.length} 条），请分批导入`)
          return
        }
        const next = [
          ...entries,
          ...usable.map((entry, index) => ({
            ...entry,
            id: `k-import-${Date.now().toString(36)}-${index}`,
            source: 'import',
            enabled: true,
            order: entries.length + index,
          })),
        ]
        if (await commit(next)) {
          setImporting(false)
          setImportText('')
        }
      }

      // 键盘操作：Esc 取消编辑、Ctrl/⌘+Enter 保存。
      const onEditorKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          cancelEdit()
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          saveDraft()
        }
      }

      const editor = () =>
        h(
          'div',
          { className: 'tac-editor', key: 'editor' },
          h('input', {
            className: 'tac-input',
            value: draft.title,
            maxLength: 60,
            placeholder: '标题：一句话说清这条知识解决什么问题',
            autoFocus: true,
            onChange: (event) => setDraft({ ...draft, title: event.target.value }),
            onKeyDown: onEditorKeyDown,
          }),
          h('input', {
            className: 'tac-input',
            value: draft.summary,
            maxLength: 200,
            placeholder: '摘要（可选）：注入索引时显示，不填取正文第一行',
            onChange: (event) => setDraft({ ...draft, summary: event.target.value }),
          }),
          h('textarea', {
            className: 'tac-textarea',
            value: draft.content,
            maxLength: 8000,
            rows: 8,
            placeholder: '正文：具体做法、命令、判断依据，可以写代码块',
            onChange: (event) => setDraft({ ...draft, content: event.target.value }),
            onKeyDown: onEditorKeyDown,
          }),
          h(
            'div',
            { className: 'tac-editor-grid' },
            h('label', { className: 'tac-field' }, h('span', { className: 'tac-field-label' }, '平台'),
              h('select', { className: 'tac-select', value: draft.platform, onChange: (event) => setDraft({ ...draft, platform: event.target.value }) },
                platforms.map((item) => h('option', { key: item, value: item }, item)),
              ),
            ),
            h('label', { className: 'tac-field' }, h('span', { className: 'tac-field-label' }, '分类'),
              h('select', { className: 'tac-select', value: draft.category, onChange: (event) => setDraft({ ...draft, category: event.target.value }) },
                categories.map((item) => h('option', { key: item, value: item }, item)),
              ),
            ),
            h('label', { className: 'tac-field tac-field-wide' }, h('span', { className: 'tac-field-label' }, '标签'),
              h('input', { className: 'tac-input', value: draft.tagsText, placeholder: '用逗号分隔，最多 8 个', onChange: (event) => setDraft({ ...draft, tagsText: event.target.value }) }),
            ),
          ),
          h(
            'div',
            { className: 'tac-editor-foot' },
            h(
              'div',
              { className: 'tac-editor-actions' },
              editingId !== 'new' &&
                h('button', { type: 'button', className: 'tac-link is-danger', onClick: () => setConfirmId(editingId) }, '删除'),
              h('button', { type: 'button', className: 'tac-btn', onClick: cancelEdit }, '取消'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'tac-btn is-primary',
                  disabled: saving || !draft.title.trim() || !draft.content.trim(),
                  onClick: saveDraft,
                },
                editingId === 'new' ? '添加' : '保存',
              ),
            ),
          ),
        )

      /** 目录行：箭头 + 文件夹 + 名称 + 数量；可折叠、可拖动、可作落点。 */
      const dirRow = (key, label, count, sub, platform, category) =>
        h(
          'div',
          {
            key,
            className: `tac-tree-dir${sub ? ' is-sub' : ''}${drag && drag.kind === (sub ? 'category' : 'platform') && drag.platform === platform && (!sub || drag.category === category) ? ' is-dragging' : ''}${dropTarget && dropTarget.kind === 'dir' && dropTarget.platform === platform && dropTarget.category === category ? ' is-drop' : ''}`,
            draggable: true,
            onClick: () => toggleDir(key),
            onDragStart: (event) => {
              setDrag(sub ? { kind: 'category', platform, category } : { kind: 'platform', platform })
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', platform)
            },
            onDragEnd: () => {
              setDrag(null)
              setDropTarget(null)
            },
            onDragOver: (event) => {
              if (!drag) return
              event.preventDefault()
              event.stopPropagation()
              setDropTarget({ kind: 'dir', platform, category })
            },
            onDrop: (event) => {
              event.preventDefault()
              event.stopPropagation()
              const current = drag
              setDrag(null)
              setDropTarget(null)
              if (!current) return
              if (current.kind === 'file') {
                if (sub) moveToDir(current.id, platform, category)
                else moveFileToPlatform(current.id, platform)
              } else if (current.kind === 'category') {
                if (sub) moveCategoryBefore(current.platform, current.category, platform, category)
                else moveCategoryToPlatformEnd(current.platform, current.category, platform)
              } else if (current.kind === 'platform') {
                movePlatformBefore(current.platform, platform)
              }
            },
          },
          h(
            'svg',
            {
              className: `tac-tree-caret${collapsed[key] ? '' : ' is-open'}`,
              viewBox: '0 0 16 16',
              width: 12,
              height: 12,
              'aria-hidden': true,
            },
            h('polygon', { points: '5,3 11,8 5,13', fill: 'currentColor' }),
          ),
          h('span', { className: 'tac-tree-icon' }, h(FolderIcon, null)),
          h('span', { className: 'tac-tree-label' }, label),
          h('span', { className: 'tac-tree-count' }, `${count}`),
        )

      /** 文件行：标题当文件名显示，点击展开编辑器；可拖动排序或拖到别的分类。 */
      const fileRow = (entry) =>
        h(
          'div',
          {
            key: entry.id,
            className: `tac-tree-file${editingId === entry.id ? ' is-active' : ''}${entry.enabled ? '' : ' is-off'}${drag && drag.kind === 'file' && drag.id === entry.id ? ' is-dragging' : ''}${dropTarget && dropTarget.kind === 'file' && dropTarget.id === entry.id ? ' is-drop' : ''}`,
            draggable: true,
            onDragStart: (event) => {
              setDrag({ kind: 'file', id: entry.id })
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', entry.id)
            },
            onDragEnd: () => {
              setDrag(null)
              setDropTarget(null)
            },
            onDragOver: (event) => {
              if (!drag) return
              if (drag.kind === 'file' && drag.id === entry.id) return
              event.preventDefault()
              event.stopPropagation()
              setDropTarget({ kind: 'file', id: entry.id })
            },
            onDrop: (event) => {
              event.preventDefault()
              event.stopPropagation()
              const current = drag
              setDrag(null)
              setDropTarget(null)
              if (!current) return
              if (current.kind === 'file') {
                if (current.id !== entry.id) moveToFile(current.id, entry)
              } else if (current.kind === 'category') {
                moveCategoryBefore(current.platform, current.category, entry.platform, entry.category)
              } else if (current.kind === 'platform') {
                movePlatformBefore(current.platform, entry.platform)
              }
            },
            onClick: () => (editingId === entry.id ? cancelEdit() : startEdit(entry)),
          },
          h('span', { className: 'tac-tree-icon' }, h(FileIcon, null)),
          h('span', { className: 'tac-tree-name' }, `${entry.title}.md`),
          entry.hits ? h('span', { className: 'tac-tree-hits' }, `${entry.hits} 次`) : null,
          h(Switch, {
            checked: entry.enabled,
            disabled: saving,
            label: `${entry.title} 启用`,
            onToggle: (next) => toggle(entry, next),
          }),
        )

      // 文件树：平台 → 分类 → 文件；搜索或筛选后仍保留分组。
      const groups = []
      const byPlatform = new Map()
      visible.forEach((entry) => {
        let group = byPlatform.get(entry.platform)
        if (!group) {
          group = { platform: entry.platform, categories: [], byCategory: new Map() }
          byPlatform.set(entry.platform, group)
          groups.push(group)
        }
        let category = group.byCategory.get(entry.category)
        if (!category) {
          category = { category: entry.category, entries: [] }
          group.byCategory.set(entry.category, category)
          group.categories.push(category)
        }
        category.entries.push(entry)
      })

      const tree = []
      // 新建编辑器放在树顶，保存后按平台/分类归位。
      if (editingId === 'new') tree.push(editor())
      for (const group of groups) {
        const platformKey = `platform:${group.platform}`
        const total = group.categories.reduce((sum, category) => sum + category.entries.length, 0)
        tree.push(dirRow(platformKey, group.platform, total, false, group.platform, ''))
        if (collapsed[platformKey]) continue
        for (const category of group.categories) {
          const categoryKey = `category:${group.platform}/${category.category}`
          tree.push(dirRow(categoryKey, category.category, category.entries.length, true, group.platform, category.category))
          if (collapsed[categoryKey]) continue
          for (const entry of category.entries) {
            tree.push(fileRow(entry))
            if (editingId === entry.id) tree.push(editor())
          }
        }
      }

      const confirmEntry = entries.find((entry) => entry.id === confirmId)
      const enabledCount = entries.filter((entry) => entry.enabled).length

      return h(
        'section',
        { className: 'tac-section', 'aria-labelledby': 'tac-knowledge-heading' },
        h(
          'div',
          { className: 'tac-header' },
          h('h2', { className: 'tac-header-title', id: 'tac-knowledge-heading' }, '知识库'),
          h(
            'div',
            { className: 'tac-header-side' },
            h('span', { className: 'tac-count' }, `共 ${entries.length} 条 · 启用 ${enabledCount} 条${visible.length !== entries.length ? ` · 筛选出 ${visible.length} 条` : ''}`),
            h('button', { type: 'button', className: 'tac-link', onClick: startCreate }, '＋ 新增知识'),
          ),
        ),
        failure && h('div', { className: 'tac-failure' }, failure),
        channel.error && h('div', { className: 'tac-failure' }, channel.error),
        h(
          'div',
          { className: 'tac-auto' },
          h(
            'div',
            { className: 'tac-auto-head' },
            h('span', { className: 'tac-auto-title' }, '自动复盘'),
            h(Switch, {
              checked: autoValue.enabled !== false,
              label: '自动复盘启用',
              onToggle: (next) => patchAuto({ enabled: next }),
            }),
          ),
          h(
            'div',
            { className: 'tac-auto-row' },
            h('span', { className: 'tac-auto-label' }, '触发'),
            h(
              'select',
              { className: 'tac-select', value: autoValue.trigger || 'marked', onChange: (event) => patchAuto({ trigger: event.target.value }) },
              h('option', { value: 'marked' }, '有标记才整理'),
              h('option', { value: 'every-turn' }, '每轮都整理'),
            ),
            h('span', { className: 'tac-auto-label' }, '待整理标记'),
            h('span', { className: 'tac-hint' }, `${data?.pendingMarks ?? 0} 条`),
          ),
          h(
            'div',
            { className: 'tac-auto-row' },
            h(ModelPicker, {
              value: { provider: autoValue.provider || '', model: autoValue.model || '' },
              groups: catalog.groups,
              loading: catalog.status === 'loading',
              failed: catalog.status === 'error' || (catalog.status === 'ready' && !catalog.groups.length && partial),
              onOpen: () => { if (catalog.status === 'error') reloadCatalog() },
              onRetry: reloadCatalog,
              // 换模型就重置强度：可选档位随模型变，旧值可能不被新模型接受。
              onChange: (next) => {
                if (next.provider !== (autoValue.provider || '') || next.model !== (autoValue.model || '')) {
                  patchAuto({ ...next, reasoningEffort: '' })
                }
              },
            }),
            h(EffortPicker, {
              value: autoValue.reasoningEffort || '',
              options: effortOptions,
              state: effortState,
              partial,
              onRetry: reloadCatalog,
              onChange: (next) => patchAuto({ reasoningEffort: next }),
            }),
            h('button', { type: 'button', className: 'tac-btn', onClick: saveAuto,
              disabled: !data?.settings || autoSaving }, autoSaving ? '保存中…' : '保存设置'),
            lastSaved === autoValue && h('span', { className: 'tac-hint', role: 'status' }, '已保存'),
          ),
          h(
            'div',
            { className: 'tac-hint' },
            '思考强度可单独设置。指定模型时只列它支持的档位；跟随会话时若所选档位不受支持，复盘使用模型默认值。',
          ),
        ),
        h(
          'div',
          { className: 'tac-toolbar' },
          h('input', {
            className: 'tac-input',
            value: keyword,
            placeholder: '搜索标题、正文或标签',
            onChange: (event) => setKeyword(event.target.value),
          }),
          h(
            'select',
            { className: 'tac-select', value: platformFilter, onChange: (event) => setPlatformFilter(event.target.value) },
            h('option', { value: '' }, '全部端'),
            platforms.map((item) => h('option', { key: item, value: item }, item)),
          ),
          h(
            'select',
            { className: 'tac-select', value: categoryFilter, onChange: (event) => setCategoryFilter(event.target.value) },
            h('option', { value: '' }, '全部类别'),
            categories.map((item) => h('option', { key: item, value: item }, item)),
          ),
          h('button', { type: 'button', className: 'tac-link', onClick: () => setImporting(true) }, '导入'),
          h('button', { type: 'button', className: 'tac-link', onClick: exportJson }, '导出'),
        ),
        data?.directory && h('div', { className: 'tac-hint' }, `文件目录：${data.directory}`),
        !entries.length && editingId !== 'new'
          ? h(
              'div',
              { className: 'tac-empty' },
              h('div', { className: 'tac-empty-icon' }),
              h('div', { className: 'tac-empty-title' }, '知识库还是空的'),
              h('div', { className: 'tac-empty-text' }, 'agent 在测试中会把验证过的做法与坑写进来；也可以手动新增或导入历史笔记。'),
              h('button', { type: 'button', className: 'tac-btn is-primary tac-empty-add', onClick: startCreate }, '新增知识'),
            )
          : h('div', { className: 'tac-tree' }, tree),
        confirmEntry &&
          h(
            'div',
            { className: 'tac-confirm-mask', onClick: () => setConfirmId(null) },
            h(
              'div',
              { className: 'tac-confirm', onClick: (event) => event.stopPropagation() },
              h('div', { className: 'tac-confirm-title' }, '删除这条知识？'),
              h('div', { className: 'tac-confirm-text' }, confirmEntry.title),
              h(
                'div',
                { className: 'tac-confirm-actions' },
                h('button', { type: 'button', className: 'tac-btn', onClick: () => setConfirmId(null) }, '取消'),
                h('button', { type: 'button', className: 'tac-btn is-primary', onClick: () => remove(confirmEntry) }, '删除'),
              ),
            ),
          ),
        importing &&
          h(
            'div',
            { className: 'tac-confirm-mask', onClick: () => setImporting(false) },
            h(
              'div',
              { className: 'tac-confirm tac-import', onClick: (event) => event.stopPropagation() },
              h('div', { className: 'tac-confirm-title' }, '导入知识'),
              h(
                'div',
                { className: 'tac-confirm-text' },
                '粘贴 JSON（{ "entries": [...] } 或数组）或 Markdown（按二、三级标题切分，一段一条）。导入的条目默认启用，可再逐条调整。',
              ),
              h('textarea', {
                className: 'tac-textarea tac-import-textarea',
                value: importText,
                placeholder: '## 小程序：weapp open 带参不生效\nopen 不刷新 query，改用 eval + wx.reLaunch…',
                onChange: (event) => setImportText(event.target.value),
              }),
              h(
                'div',
                { className: 'tac-confirm-actions' },
                h('button', { type: 'button', className: 'tac-btn', onClick: () => setImporting(false) }, '取消'),
                h(
                  'button',
                  { type: 'button', className: 'tac-btn is-primary', disabled: saving || !importText.trim(), onClick: runImport },
                  '导入',
                ),
              ),
            ),
          ),
      )
    }

    // ------------------------------------------------------------------
    // 样式（只用主题 token，跟随明暗主题）
    // ------------------------------------------------------------------

    const CSS = `
.tac-page { display: flex; flex-direction: column; gap: 10px; background: transparent; color: var(--dsw-alias-label-primary); }
.tac-summary { color: var(--dsw-alias-label-secondary); }
.tac-section { display: flex; flex: none; flex-direction: column; min-width: 0; gap: 10px; }
.tac-section + .tac-section { margin-top: 10px; padding-top: 20px; border-top: 1px solid var(--dsw-alias-border-l1); }
.tac-header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 16px; }
.tac-header-title { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; }
.tac-header-side { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
.tac-count { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.tac-hint { font-size: 10.5px; color: var(--dsw-alias-label-secondary); word-break: break-all; }
.tac-auto { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
.tac-auto-head { display: flex; align-items: center; justify-content: space-between; }
.tac-auto-title { font-size: 12.5px; font-weight: 600; }
.tac-auto-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tac-auto-row .tac-input { width: auto; flex: 1 1 160px; min-width: 120px; }
.tac-auto-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
/* 模型选择：输入框即搜索框，下拉平铺 provider/model 列表 */
.tac-model { position: relative; flex: 1 1 200px; min-width: 170px; }
.tac-model-input { width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; padding: 6px 8px; outline: none; text-overflow: ellipsis; }
.tac-model-input::placeholder { color: var(--dsw-alias-label-secondary); }
.tac-model-input:focus { border-color: var(--dsw-alias-brand-primary); }
/* 思考强度下拉：与模型输入框同款外观，宽度更窄，浮层右对齐避免溢出。 */
.tac-model-effort { flex: 0 0 auto; width: 132px; min-width: 132px; }
.tac-model-trigger { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; padding: 6px 8px; cursor: pointer; text-align: left; }
.tac-model-trigger:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.tac-model-trigger-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tac-model-caret { flex: none; font-size: 10px; color: var(--dsw-alias-label-secondary); }
.tac-model-effort .tac-model-pop { left: auto; right: 0; width: auto; min-width: 100%; max-width: 220px; }
.tac-model-pop { position: absolute; z-index: 30; top: calc(100% + 6px); left: 0; width: 268px; max-width: min(300px, 80vw); max-height: 280px; overflow-y: auto; display: flex; flex-direction: column; gap: 1px; padding: 6px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-overlay); box-shadow: 0 12px 28px rgba(0,0,0,.16); }
.tac-model-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; box-sizing: border-box; text-align: left; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; padding: 5px 7px; cursor: pointer; }
.tac-model-item:hover { background: var(--dsw-alias-bg-layer-2); }
.tac-model-item.is-active { background: var(--dsw-alias-bg-layer-2); }
.tac-model-tags { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.tac-model-note { font-size: 10px; color: var(--dsw-alias-label-secondary); }
.tac-model-check { color: var(--dsw-alias-brand-primary); font-size: 11px; }
.tac-model-state { display: flex; align-items: center; gap: 8px; padding: 8px 7px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.tac-model-retry { border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; font-size: 11.5px; padding: 0; cursor: pointer; text-decoration: underline; }
.tac-link { border: 0; background: transparent; padding: 0; font-size: 11.5px; color: var(--dsw-alias-brand-primary); cursor: pointer; }
.tac-link.is-danger { color: var(--dsw-alias-state-error-primary); }
.tac-link:disabled { opacity: .5; cursor: default; }
.tac-list { display: flex; flex-direction: column; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; max-height: min(400px, 42vh); overflow-x: hidden; overflow-y: auto; scrollbar-width: thin; }
.tac-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: var(--dsw-alias-bg-layer-1); cursor: pointer; position: relative; }
.tac-row + .tac-row, .tac-row + .tac-editor, .tac-editor + .tac-row { border-top: 1px solid var(--dsw-alias-border-l1); }
.tac-row:hover { background: var(--dsw-alias-bg-layer-2); }
.tac-row.is-dragging { opacity: .6; }
.tac-row.is-drop { box-shadow: inset 0 2px 0 var(--dsw-alias-brand-primary); }
.tac-grip-wrap { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 18px; color: var(--dsw-alias-state-idle-primary); cursor: grab; }
.tac-grip-wrap:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); border-radius: 4px; }
.tac-grip { fill: currentColor; }
.tac-row-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.tac-row-title { font-size: 12.5px; font-weight: 700; }
.tac-row-preview { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tac-switch { width: 36px; height: 20px; border-radius: 10px; border: 0; padding: 0; background: var(--dsw-alias-border-l2); position: relative; cursor: pointer; flex: none; transition: background .15s; }
.tac-switch.is-on { background: var(--dsw-alias-label-primary); }
.tac-switch:disabled { opacity: .6; cursor: default; }
.tac-switch-knob { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-bg-base); transition: transform .15s; }
.tac-switch.is-on .tac-switch-knob { transform: translateX(16px); }
.tac-editor { display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--dsw-alias-bg-layer-2); }
.tac-input, .tac-textarea { width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12.5px; padding: 7px 10px; outline: none; }
.tac-input:focus, .tac-textarea:focus { border-color: var(--dsw-alias-brand-primary); }
.tac-textarea { resize: vertical; min-height: 96px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; }
.tac-editor-foot { display: flex; align-items: center; justify-content: space-between; }
.tac-editor-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.tac-btn { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; padding: 5px 12px; border-radius: 8px; cursor: pointer; }
.tac-btn.is-primary { background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); border-color: transparent; }
.tac-btn:disabled { opacity: .5; cursor: default; }
.tac-failure { font-size: 11.5px; color: var(--dsw-alias-state-error-primary); }
.tac-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 28px 0 32px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.tac-empty-icon { width: 36px; height: 36px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2); }
.tac-empty-title { font-size: 13px; font-weight: 700; }
.tac-empty-add { min-width: 96px; }
.tac-confirm-mask { position: fixed; inset: 0; background: rgba(0,0,0,.25); display: flex; align-items: center; justify-content: center; z-index: 60; }
.tac-confirm { width: 300px; border-radius: 12px; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1); padding: 18px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 12px 32px rgba(0,0,0,.18); }
.tac-confirm-title { font-size: 13px; font-weight: 700; }
.tac-confirm-text { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.tac-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
.tac-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tac-toolbar .tac-input { flex: 1 1 160px; min-width: 140px; width: auto; }
.tac-select { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; padding: 6px 8px; outline: none; }
.tac-select:focus { border-color: var(--dsw-alias-brand-primary); }
.tac-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tac-chip { font-size: 10.5px; line-height: 1.6; padding: 0 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.tac-editor-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.tac-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.tac-field-wide { grid-column: 1 / -1; }
.tac-field-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.tac-field .tac-input, .tac-field .tac-select { width: 100%; box-sizing: border-box; }
.tac-empty-text { font-size: 11.5px; color: var(--dsw-alias-label-secondary); text-align: center; max-width: 320px; line-height: 1.6; }
.tac-import { width: min(560px, 86vw); }
.tac-import-textarea { min-height: 180px; }
/* 主面板页面：撑满 main 区域，自身滚动，内容列最宽 960px。 */
.tac-page.is-page { flex: 1; min-height: 0; width: 100%; box-sizing: border-box; max-width: 960px; margin: 0 auto; padding: 28px clamp(20px, 4vw, 48px) 48px; overflow-y: auto; }
.tac-page-head { display: flex; flex-direction: column; gap: 6px; }
.tac-page-title { margin: 0; font-size: 20px; font-weight: 500; line-height: 28px; }
.tac-page-sub { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
.tac-nav-icon { display: block; }
/* 文件树：平台 → 分类 → 文件，目录可折叠，文件行紧凑 */
.tac-tree { display: flex; flex-direction: column; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; max-height: min(520px, 58vh); overflow-x: hidden; overflow-y: auto; scrollbar-width: thin; background: var(--dsw-alias-bg-layer-1); }
.tac-list > *, .tac-tree > * { flex-shrink: 0; }
.tac-tree > * + * { border-top: 1px solid var(--dsw-alias-border-l1); }
.tac-tree-dir { display: flex; align-items: center; gap: 8px; padding: 7px 12px; cursor: pointer; user-select: none; }
.tac-tree-dir.is-sub { padding-left: 30px; }
.tac-tree-dir:hover { background: var(--dsw-alias-bg-layer-2); }
.tac-tree-caret { flex: none; color: var(--dsw-alias-label-secondary); transition: transform .12s; }
.tac-tree-caret.is-open { transform: rotate(90deg); }
.tac-tree-icon { display: inline-flex; flex: none; color: var(--dsw-alias-label-secondary); }
.tac-tree-label { font-size: 12.5px; font-weight: 600; }
.tac-tree-count { margin-left: auto; font-size: 11px; color: var(--dsw-alias-label-secondary); }
.tac-tree-file { display: flex; align-items: center; gap: 8px; padding: 6px 12px 6px 48px; cursor: pointer; }
.tac-tree-file:hover { background: var(--dsw-alias-bg-layer-2); }
.tac-tree-file.is-active { background: var(--dsw-alias-bg-layer-2); }
.tac-tree-file.is-off .tac-tree-name { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
.tac-tree-file.is-dragging { opacity: .45; }
.tac-tree-file.is-drop { box-shadow: inset 0 2px 0 var(--dsw-alias-brand-primary); }
.tac-tree-dir.is-drop { background: var(--dsw-alias-bg-layer-2); box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary); }
.tac-tree-dir.is-dragging { opacity: .45; }
.tac-tree-name { flex: 1; min-width: 0; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tac-tree-hits { flex: none; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
`

    // ------------------------------------------------------------------
    // 注册
    // ------------------------------------------------------------------

    /** 侧栏入口 id 与主面板 key：sidebar 点击时按这个 id 切换主面板。 */
    const PANEL_ID = 'test-engineering-settings'

    return {
      inject: ['slots'],
      apply(ctx) {
        // 左侧导航入口：注册图标，行标题用 label；order 排在「记忆系统」之后、「更多」之前。
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => '测试工程配置' },
            PanelIcon,
          ),
        )
        // 这是插件全局设置，不调用 selectModel，不会改变任何真实会话的模型。
        // DSH 0.3 起模型目录由 remote.models.catalog() 提供；远程命名空间可选，
        // 即使宿主断开，知识库仍能打开、保留草稿并重试。
        const readCatalog = () => {
          const models = ctx.get('remote.models')
          if (!models) throw new Error('会话模型目录暂不可用')
          return models.catalog()
        }
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, (props) => h(PluginPage, { ...props, readCatalog })),
        )
        // 与 dsh-image-gen 同位置：composer 工具行右侧，提交按钮之前。
        // 这个位置在新会话草稿页也会渲染；left 位置在草稿页不渲染，别改回去。
      },
    }
  },
})
