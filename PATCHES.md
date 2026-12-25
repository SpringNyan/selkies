# Selkies 2.3.1 本地补丁说明

本文件只用于内部维护和后续与上游 2.3.1 / 新版本同步时对照，不作为对外文档发布。

基线：上游 `2.3.1`（当前 `main` 指向的 `d671debc`）。分支 `2.3.1-patch` 上所有相对该基线新增的行为都在这里描述。

同步原则：

- 已有上游文件只保留必要代码改动，不改动原有注释、docblock、文档等非行为内容；行为说明统一放在本文件。
- 新的行为逻辑尽量放在新增文件中。已有文件只保留入口、状态字段、消息分发和少量 hook。
- 合并上游时优先保留本文件列出的改动，再解决上游在同一位置的新改动。若上游已经提供等价能力，记录差异后决定是否移除本地 patch。
- 不新增服务器设置、Rust 代码或 wire 协议；以下行为全部在 web 客户端实现。

---

## 1. RTS 手势

### 开关和入口

- 新增本地存储键 `rts_gestures`，默认关闭。
- Dashboard 状态：`rtsGestures`、`toggleRtsGesture`；触摸工具栏和 sidebar 的 touch 按钮组中新增 `.rts-gestures-button`，显示 “RTS Gestures / RTS 手势”。
- Dashboard 通过 `setRtsGestureMode` 消息通知两个 core；core 持久化开关并在初始化时调用 `Input.setRtsGestureMode(...)`。
- `Input` 保存 `_rtsGestureMode` 和 `_rtsGesture`（`RtsGestureController`），切换模式、`_resetPointerState`、`detach_context` 时调用控制器 `reset()` 释放按键和计时。
- 关闭时完全不进入 RTS 分支，直接触摸和 trackpad 仍走原有代码。
- 与原版单指行为相比只有一处差异：750ms 长按原版是右键点击（直接触摸在 750ms 发出，触控板在抬起时发出），本补丁改成按住左键拖动。其余单指点击、拖动、触控板 180ms 接住逻辑均保持原版。原版直接触摸单指没有 180ms 接住，本补丁没有添加。

### 直接触摸（非 trackpad mode）

仅在 RTS 开启、非 trackpad mode 时接管触摸事件。复用现有时间点，不新增触摸时间常量：

- 长按：`LONG_PRESS_MS = 750`，漂移上限沿用 `LONG_PRESS_MAX_MOVEMENT_SQ`，防主线程卡顿的确认沿用 `LONG_PRESS_SETTLE_MS = 50`。
- 点击阈值、多指触摸最大点击时间、双指移动阈值沿用 `_TAP_THRESHOLD_DISTANCE_SQ`、`_TAP_MAX_DURATION`、`TWO_FINGER_SLOP_PX`。

行为：

- 单指点击：保持原有左键点击。
- 单指立即拖动：保持原有左键拖动；打开单指滚动时保持原有滚动行为。
- 单指长按：750ms 后按住左键，之后移动即左键拖动，抬手释放；不再走原来的长按抬手右键点击。
- 双指点击：所有本次手指抬起后，在双指中点发送右键点击。
- 双指立即拖动：超过双指阈值后交给原有 `_twoFingerStart` / `_twoFingerMove`，保持既有滚轮和缩放行为。
- 双指长按：只看 750ms 之前的移动；750ms 时在中点按住右键并立即进入拖动，之后移动全部为右键拖动，不再进入滚轮/缩放，抬手释放。
- 三指点击：在三指接触点算术平均（重心）位置发送中键点击。
- 三指立即移动：超过阈值后本次手势作废，什么都不发送，直到全部抬起。
- 三指长按：同样只看 750ms 之前的移动；750ms 时在重心位置按住中键并立即进入拖动，之后移动全部为中键拖动，抬手释放。
- 四指及以上：不产生按键，整段手势作废。
- 手指数量变化：立即释放当前 RTS 按住的按钮并取消候选计时；新数量重新开始判定。例如单指已按住左键时第二指落下会先释放左键，再进入双指候选。
- 多指点击必须是整组手指全部抬起；部分手指先抬起时等待，不提前发送点击。
- 直接触摸没有双击接住：多指点击在全部抬起时发送约 10ms 的点击脉冲，与直接触摸单指的点击方式一致。
- 保留原有 `allow-native-input` 和触控笔豁免。

### Trackpad mode

RTS 开启且处于 trackpad mode 时：

- 单指：点击仍为左键；180ms tap-hold 和第二下触摸接住拖动沿用原有逻辑；移动指针和加速沿用原有 `_trackpadMove`；750ms 长按改为按住左键并可拖动，替代原来长按抬手右键。
- 双指：点击为右键；立即拖动仍为原有滚动/缩放；长按只看 750ms 之前的移动，750ms 时按住右键并立即进入拖动，之后不再进入滚动/缩放；180ms 窗口内第二组双指触摸接住右键拖动。
- 三指：点击为中键；立即移动什么都不做；长按只看 750ms 之前的移动，750ms 时按住中键并立即进入拖动；180ms 窗口内第二组三指触摸接住中键拖动。
- 多指 tap 只有所有本次手指抬起后才发送按下，随后保留 180ms 释放窗口；手指先后抬起不提前触发完整点击。
- 多指的 180ms 接住是单指触控板规则的扩展（原版多指只有约 50ms 点击脉冲）：窗口内第一根手指落下就取消释放并保持按钮，从这根手指起 180ms 内凑齐同数量手指立即接住拖动，不重新按下；没凑齐则释放按钮，按普通多指手势继续。
- 凑齐数量前如果移动超过 tap 阈值，立即释放已按住的右键/中键，并从原接触点继续普通单指移动或双指滚动/缩放。
- 窗口内出现同数量手指时接住当前按钮进入拖动，不提前释放也不重复按下；等待多指抬起时新落下的手指不会被忽略。
- 从多指降到单指时释放 RTS 按钮，保留原有 `TRACKPAD_HANDOFF_MS` 的指针交接逻辑。
- 每个会话只释放自己拥有的按钮位，不清除其他输入来源已经按住的按钮。

### 新增文件

- `web/selkies-web-core/lib/rts-gestures.ts`：直接触摸和 trackpad 两个状态机及按钮所有权管理。
- `tests/tools/rts_gestures_audit.ts`：虚拟时钟下的 RTS 手势审计。

---

## 2. RTS 键盘

### 开关和入口

- 新增本地存储键 `rts_keyboard`，默认关闭，由 dashboard 持有并持久化。
- Dashboard 状态：`rtsKeyboard`、`toggleRtsKeyboard`；工具栏/sidebar 中新增 `.rts-keyboard-button`，显示 “RTS Keyboard / RTS 键盘”。
- `App.tsx` 始终挂载 `<RtsKeyboard />`，由开关决定是否渲染覆盖层。
- 新增文件：
  - `web/selkies-web-core/lib/rts-keyboard.ts`：固定布局、命中、选择器、模式按钮和按键模型。
  - `web/selkies-dashboard/src/panels/rts-keyboard.tsx`：DOM 覆盖层和事件转发。
  - `web/selkies-dashboard/src/panels/rts-keyboard.css`：透明 Winlator 风格样式。

### 固定布局

参照 Winlator v11 的 RTS 配置，不能编辑、增删、拖动或缩放：

- 左上：`0–9` 循环选择器，实际显示顺序是 `1,2,…,9,0`。
- 右上：`A–Z` 循环选择器。
- 左侧 2 列 × 5 行：
  - `Esc | Del`
  - `Tab | Up`
  - `Left | Right`
  - `Shift | Down`
  - `Ctrl | Alt`
- 右侧在原有 `RMB | Bksp` 行上方新增一行：
  - `MMB | 模式切换`
- 右侧原有两行：
  - `RMB | Bksp`
  - `Space | Enter`

### 按键和指针行为

- 普通键：按下立即发送 keydown，保持，抬起发送 keyup。
- 手指滑出已按住的键后仍保持该键，直到该手指抬起或取消。
- 多指可以同时按住不同按键，各指针独立。
- `Ctrl` / `Shift` / `Alt` 作为真实修饰键发送，合成 `KeyboardEvent` 的修饰状态会传递给后续按键。
- 键盘事件通过 `window` 上的合成 `KeyboardEvent` 交给现有输入处理器，不新增键盘协议。
- `MMB` 发送鼠标中键（按钮 1），`RMB` 发送鼠标右键（按钮 2）。通过 dashboard 的 `setRtsPointerButton` 消息调用 `Input.setPointerButton`，不新增 wire 协议。
- `Input.setPointerButton` 直接更新按钮位，并按当前模式调用 `_sendRtsPointerState`：trackpad mode 发送 `m2,0,0,mask,0`，直接触摸发送当前绝对指针状态（指针锁定时为相对零位移）。
- 取消、指针丢失捕获、窗口失焦、页面隐藏、卸载或关闭开关时释放所有 RTS 键、鼠标键和计时。

### 选择器

按 Winlator 原版可见行为实现：

- 点击阈值 200ms，滚动阈值 10px，点击后 30ms 释放。
- 按下时按当前滚动偏移和位置确定一个值，并启动 200ms 计时。
- 移动达到 10px 进入滚动并取消计时；滚动只改显示偏移，不发送任何键。
- 未滚动且在 200ms 内抬起：发送该值 keydown，30ms 后 keyup。
- 未滚动且按住达到 200ms：发送 keydown，抬手时 keyup。
- 按住超过 200ms 后再滚动：此前按下的值在抬起时释放，滚动不发送新值。
- 滚动后直接抬起：不发送滚动后停在的值，也不复刻 Winlator 对按下瞬间旧值的无配对释放。
- 每个选择器只跟踪一根手指，其他手指仍可同时按普通键。
- 选择器显示 6 个槽位，以横向循环方式移动。

### 透明样式和高亮

- 参照 Winlator：透明背景、圆角描边，不填充整个控件，不使用模糊或阴影。
- 默认颜色为 40% 白色，按下的活动状态为 40% 蓝色 `#0277BD`。
- 普通键/鼠标键只高亮被按住的单个控件。
- 选择器不高亮整条，只高亮手指当前所在的一个数值槽位；滚动时高亮跟随手指下的值。
- 覆盖层其余区域完全透明且 `pointer-events: none`，触摸仍落到 stream；只有控件自身接收指针。
- 保留 iOS 防长按选中/系统菜单处理：非 passive 的 `touchstart` / `touchmove` 阻止默认行为和冒泡，阻止 `contextmenu`、`selectstart`、`dragstart`，并设置 `touch-action: none`、`user-select: none`、`-webkit-user-select: none`、`-webkit-touch-callout: none`。

### 竖屏/横屏

- 只用 `window.matchMedia('(orientation: landscape)')` 判断横屏，并监听其 `change` 事件。
- 竖屏时不渲染键盘控件，进入竖屏时释放所有按住的键、鼠标键和计时；横屏恢复显示。
- 开关状态保留；模式按钮切换的 WASD 内存状态在横竖屏切换造成的暂时隐藏期间保留。

### 模式切换按钮

- 点击：短按后等待轻触保持窗口，窗口内没有第二次按压时切换当前触摸 / 触控板模式，调用 dashboard 现有的 `toggleTrackpad`，沿用既有 `touchinput:touch` / `touchinput:trackpad` 路径。
- 图标：触控板模式显示 `Touchpad`，直接触摸模式显示 `Hand`。
- 长按：到达 `LONG_PRESS_MS`（750ms）时**立即**切换左侧方向键为 WASD（或切回方向键），不等抬起，不使用 settle 延迟；触发后抬起不再执行点击切换。
- 未到 750ms 就抬起视为点击，只切换触摸 / 触控板模式。
- 双击：沿用输入层轻触保持的 `TRACKPAD_TAP_HOLD_MS`（180ms）窗口，上游 `input.ts` 仅增加 `export`。第一次短按先等待该窗口，窗口内第二次按压开始并短按抬起时只收起键盘，不切换触摸 / 触控板模式；第二次按压变为长按或被取消时不算双击，第一次单击照常切换模式。收起会释放所有正按住的键和鼠标键。
- 方向键映射：
  - 上：`ArrowUp / ↑` ↔ `KeyW / W`
  - 左：`ArrowLeft / ←` ↔ `KeyA / A`
  - 右：`ArrowRight / →` ↔ `KeyD / D`
  - 下：`ArrowDown / ↓` ↔ `KeyS / S`
- WASD 状态只存在于当前 RTS 键盘控制器内存中，不跨页面重载保留；重新打开 RTS 键盘恢复方向键。
- 750ms 常量与 Input 共用：`LONG_PRESS_MS` 从 `web/selkies-web-core/lib/input.ts` 导出，RTS 键盘直接引用。

### 收起和恢复

- 双击模式按钮后 RTS 键盘控件消失，只保留左下角恢复按钮。恢复按钮透明、带 RTS 控件的描边，使用与浮动屏幕键盘按钮相同的图标按钮尺寸和 16px 边距，位置左右对称；点击后恢复键盘，输入模式和 WASD 选择保持不变。
- “已收起”只存在于 dashboard 组件内存，刷新页面后丢失，也不改变 RTS 总开关。开关为开时显示完整键盘；关闭 RTS 开关再打开也从完整键盘开始。
- 恢复按钮只在横屏显示。
- 恢复按钮边距与浮动屏幕键盘按钮默认的 16px 边距一致。

---

## 3. 侧栏刷新按钮

- Sidebar 头部 `header-controls` 中新增刷新按钮 `.refresh-button`，点击执行 `window.location.reload()`。
- 使用 `lucide-react` 的 `RefreshCw` 图标。
- 新增翻译键 `refreshPageTitle`（所有 locale）。
- 行为只在 sidebar 布局出现，不改变其他布局。

---

## 4. 触摸端 sidebar 手柄退出 gaming mode

- 在 touch 客户端且处于 gaming mode 时，sidebar 手柄保持可见。
- 点击该手柄直接退出 gaming mode（`d.toggleGamingMode()`），不再切换抽屉开关。
- 手柄的 aria-label / title 在 touch + gaming mode 时使用 `gamingModeTitle`。
- 桌面端和非 gaming mode 行为不变。
- sidebar 的 touch 开关列表包含新增的 RTS 手势和 RTS 键盘按钮。

---

## 5. 统一全屏键盘锁

- 普通全屏（README 中 “Fullscreen”，按钮或 `Ctrl+Shift+F`）现在也请求键盘锁，与 gaming mode 使用同一机制：
  - `Input.enterFullscreen()` 向 `requestFullscreen` 传入 `_gamingFullscreenOptions()`。
  - `_onFullscreenChange()` 在进入任意全屏时调用 `requestKeyboardLock()`；指针锁仍只在 gaming mode 下开启。
  - `requestKeyboardLock()` 不再要求 `gamingMode`；只有 Keyboard Lock API 和 fullscreen `keyboardLock` 都不可用时，才在 gaming mode 下提示用户无法锁定键盘，普通全屏不弹此提示。
- 相关测试 `tests/tools/pointer_lock_audit.ts` 的断言已更新为：普通全屏锁定键盘但不锁指针。
- 原始 `docs/usage.md` 中对应的说明改动已撤回，行为以本文件为准，避免改上游文档。

---

## 6. 测试和审计

- 新增单元审计并注册到 `crates/xtask/src/suites/table.rs` 的 unit tier：
  - `tools/rts_gestures_audit.ts`
  - `tools/rts_keyboard_audit.ts`
- `tests/e2e/touch_controls.spec.ts` 增加 RTS 键盘和手势检查，并在 Firefox 持久 profile 清理时加入 `rts_gestures`、`rts_keyboard`。
- 相关已有测试的期望随上述行为调整：`tests/tools/pointer_lock_audit.ts`（统一全屏键盘锁）。

---

## 7. 上游同步检查清单

同步新上游时按以下顺序检查：

1. `web/selkies-web-core/lib/input.ts`：确认 RTS hook（`_rtsGestureMode`、`_rtsGesture`、`setRtsGestureMode`、`setPointerButton`、`_sendRtsPointerState`、`_handleTouchEvent` 入口、`_resetPointerState`、`detach_context`）和 `LONG_PRESS_MS` 导出仍在。
2. `web/selkies-web-core/selkies-ws-core.ts` 和 `selkies-wr-core.ts`：确认 `setRtsGestureMode`、`setRtsPointerButton` 消息处理，初始化应用和持久化读写仍在。
3. `web/selkies-dashboard/src/state/dashboard.tsx`、`layouts/actions.ts`、`panels/tools.tsx`、`layouts/sidebar/index.tsx`：确认两个 RTS 状态/动作、sidebar 刷新按钮、touch sidebar gaming-mode 退出行为。
4. `web/selkies-dashboard/src/App.tsx`：确认 `<RtsKeyboard />` 仍挂载。
5. 新增文件 `rts-gestures.ts`、`rts-keyboard.ts`、`rts-keyboard.tsx`、`rts-keyboard.css` 和对应审计是否被上游同目录改动影响。
6. `web/selkies-dashboard/src/translations.ts`：确认 `rtsGesturesTitle`、`rtsKeyboardTitle`、`rtsModeButtonTitle`、`refreshPageTitle` 在所有 locale 保留。
7. `tests/e2e/touch_controls.spec.ts`、`tests/tools/pointer_lock_audit.ts`、`crates/xtask/src/suites/table.rs`：确认测试入口和清理键没有被上游覆盖。
