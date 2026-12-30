# Selkies 2.3.1 本地补丁说明

本文件只用于内部维护和后续与上游 2.3.1 / 新版本同步时对照，不作为对外文档发布。

基线：上游 `2.3.1`（当前 `main` 指向的 `d671debc`）。分支 `2.3.1-patch` 上所有相对该基线新增的行为都在这里描述。

同步原则：

- 已有上游文件只保留必要代码改动，不改动原有注释、docblock、文档等非行为内容；行为说明统一放在本文件。
- 新的行为逻辑尽量放在新增文件中。已有文件只保留入口、状态字段、消息分发和少量 hook。
- 合并上游时优先保留本文件列出的改动，再解决上游在同一位置的新改动。若上游已经提供等价能力，记录差异后决定是否移除本地 patch。
- 不新增服务器设置、Rust 代码或 wire 协议；以下行为全部在 web 客户端实现。

---

## 1. RTS 键盘

### 开关和入口

- 新增本地存储键 `rts_keyboard`，默认关闭，由 dashboard 持有并持久化。
- Dashboard 状态：`rtsKeyboard`、`toggleRtsKeyboard`；工具栏/sidebar 中新增 `.rts-keyboard-button`，显示 “RTS Keyboard / RTS 键盘”。
- `.rts-keyboard-button` 使用 `KeyboardMusic` 图标。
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
- `wasd-extra` 布局时在左侧按键区右侧增加一列，与上述 5 行对齐，自上而下为 `Q | E | R | F | C`；其他布局不显示该列。
- 右侧在原有 `RMB | Bksp` 行上方新增一行：
  - `MMB | 滚轮`
- 右侧原有两行：
  - `RMB | Bksp`
  - `Space | Enter`
- 模式切换键位于 `A–Z` 选择器的下一行，与右列按钮右对齐；与选择器的间距等于下方按钮行间距（16:9 基准）。

### 按键和指针行为

- 普通键：按下立即发送 keydown，保持，抬起发送 keyup。
- 手指滑出已按住的键后仍保持该键，直到该手指抬起或取消。
- 多指可以同时按住不同按键，各指针独立。
- `Ctrl` / `Shift` / `Alt` 作为真实修饰键发送，合成 `KeyboardEvent` 的修饰状态会传递给后续按键。
- 键盘事件通过 `window` 上的合成 `KeyboardEvent` 交给现有输入处理器，不新增键盘协议。
- `MMB` 发送鼠标中键（按钮 1），`RMB` 发送鼠标右键（按钮 2）。通过 dashboard 的 `setRtsPointerButton` 消息调用 `Input.setPointerButton`，不新增 wire 协议。
- `Input.setPointerButton` 直接更新按钮位，并按当前模式调用 `_sendRtsPointerState`：trackpad mode 发送 `m2,0,0,mask,0`，直接触摸发送当前绝对指针状态（指针锁定时为相对零位移）。
- 取消、指针丢失捕获、窗口失焦、页面隐藏、卸载或关闭开关时释放所有 RTS 键、鼠标键和计时。
- 滚轮键使用 `ChevronsUpDown` 图标。单独点击不发送任何输入；按住后由另一根手指在空白区域上下划动发送滚轮刻度。刻度距离与普通触摸滚动共用 `TOUCH_SCROLL_NOTCH_PX`（50px），余量跨移动保留；上划发送 wheel up，下划发送 wheel down。通过 `setRtsWheel` 消息调用 `Input.setRtsWheel`，不改变 `buttonMask`，不新增 wire 协议。

### 模式切换时的释放与丢失抬起兜底

- 触摸 / 触控板模式每次变化时（模式键或 sidebar 切换），RTS 键盘控制器复位：释放所有仍按住的 RTS 键和鼠标键，清掉选择器、模式单击和滚轮等待状态，保留 WASD 选择；不释放实体键盘按键。
- RTS 键盘覆盖层在窗口捕获阶段监听 `pointerup` / `pointercancel`，释放控制器仍持有的 pointer id；同一 pointer id 的新按下会先释放旧的未抬起状态，避免 pointer id 复用后永久拒绝或按键卡住。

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

- 默认 `outline` 样式参照 Winlator：透明背景、圆角描边，不填充整个控件，不使用模糊或阴影；颜色为 40% 白色，按下的活动状态为 40% 蓝色 `#0277BD`。
- `filled` 样式只通过 CSS 把控件变为约 35% 白色半透明填充、透明边框，并将文字/图标/分隔线提高为约 85% 白色；按下仍为 40% 蓝色填充并提高文字亮度。不改变 DOM 结构、字号、图标尺寸、布局和选择器几何；恢复按钮同样跟随当前样式。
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
- 图标：直接触摸模式显示 `Pointer`，触控板模式显示 `Touchpad`。
- 双击：沿用输入层轻触保持的 `TRACKPAD_TAP_HOLD_MS`（180ms）窗口。第二次短按抬起后再等待一个窗口，期间没有第三次按压时循环方向键布局：`arrows`（↑←→↓）→ `wasd`（W A D S）→ `wasd-extra`（W A D S + 右侧 QERFC 列）→ `arrows`；不切换触摸 / 触控板模式、不收起键盘。QERFC 只在 `wasd-extra` 布局显示并响应，普通按下发送小写 key/code 并带大写 `shiftedKey`，与现有字母键一致。
- 三次点击：三次短按（每次按下到上一次抬起的间隔在 `TRACKPAD_TAP_HOLD_MS` 内）在第三次抬起时切换按键透明样式 `outline` / `filled`，不切换触摸 / 触控板模式、不切换布局、不收起键盘。
- 滑动：模式键按下后移动超过 10px 滑动阈值即取消本次按压，丢弃未完成的模式点击序列，不触发单击/双击/三连/长按，也不保留按下高亮；阈值内抖动仍按点击处理。
- 长按：到达 `LONG_PRESS_MS`（750ms）时**立即**收起键盘，释放所有正按住的键、鼠标键和计时；长按发生在第 1、2、3 次按压时，先提交此前已完成的短按序列（1 次切换模式，2 次循环一次布局），再收起键盘。取消第 2、3 次按压也提交此前完整序列，不收起、不切换样式。
- 未到 750ms 就抬起视为点击，只切换触摸 / 触控板模式。
- 样式状态：默认 `outline`，三连后为 `filled`，作用于所有 RTS 控件、选择器分隔线和收起后的恢复按钮。
- 方向键映射：
  - 上：`ArrowUp / ↑` ↔ `KeyW / W`
  - 左：`ArrowLeft / ←` ↔ `KeyA / A`
  - 右：`ArrowRight / →` ↔ `KeyD / D`
  - 下：`ArrowDown / ↓` ↔ `KeyS / S`
- 布局状态只存在于当前 RTS 键盘控制器内存中，不跨页面重载保留；重新打开 RTS 键盘恢复 `arrows`。
- 按键样式状态只存在于当前 RTS 键盘控制器内存中，在隐藏/恢复和输入模式切换期间保留，刷新页面或关闭再打开 RTS 键盘恢复 `outline`。
- 750ms 常量与 Input 共用：`LONG_PRESS_MS` 从 `web/selkies-web-core/lib/input.ts` 导出，RTS 键盘直接引用。

### 收起和恢复

- 按住模式按钮收起后 RTS 键盘控件消失，只保留左下角恢复按钮。恢复按钮使用 `KeyboardMusic` 图标，跟随当前 outline/filled 样式，使用与浮动屏幕键盘按钮相同的图标按钮尺寸和 16px 边距，位置左右对称；点击后恢复键盘，输入模式、布局和样式保持不变。
- “已收起”只存在于 dashboard 组件内存，刷新页面后丢失，也不改变 RTS 总开关。开关为开时显示完整键盘；关闭 RTS 开关再打开也从完整键盘开始。
- 恢复按钮只在横屏显示。
- 恢复按钮边距与浮动屏幕键盘按钮默认的 16px 边距一致。

---

## 2. RTS 触摸手势

### 开关和入口

- 新增本地存储键 `rts_gestures`，默认关闭，由 core 持久化。
- Dashboard 状态：`rtsGestures`、`toggleRtsGestures`；sidebar 触控开关列表新增 `.rts-gestures-button`，标题键 `rtsGesturesTitle`（所有 locale），发送 `setRtsGestureMode` 消息。
- `.rts-gestures-button` 使用 `MousePointerClick` 图标。
- `selkies-ws-core.ts`、`selkies-wr-core.ts` 读取并在创建输入实例时应用 `rts_gestures`；消息 `setRtsGestureMode` 保存并调用 `Input.setRtsGestureMode`。
- `Input.setRtsGestureMode` 切换开关时调用既有 `_resetPointerState()`，清掉触摸状态和按住的按钮。
- 新增文件 `web/selkies-web-core/lib/rts-gestures.ts`；`input.ts` 只增加 RTS 字段、构造接线、入口钩子、接管方法和重置清理，原版触摸/触控板处理器主体不搬移、不拆分、不重写。

### 判定原则

- 1 指映射左键，2 指映射右键，3 指映射中键；大于 3 指无动作到全部抬起。
- 尚未决定动作的候选态增减手指，立即按新的手指数重新判定。
- 单指长按从原版右键点击改为左键按住拖动；二指、三指沿用单指行为，按键分别为右键、中键。长按时刻、迟到补偿和长按前移动限制沿用原版，`Input` 把原有常量传给控制器。
- tap 的所有手指数都采用原版单指时间规则；直接触摸在 250–749ms 抬起二指、三指也分别点击右键、中键。直接触摸使用原有点击短脉冲；触控板使用原点按后 `TRACKPAD_TAP_HOLD_MS` 释放机制。直接触摸多指点击的落点取进入等待抬指时所有接触点的中点，逐根抬起也保持该中点；剩余手指随后移动转为拖动时仍使用当前剩余手指中点。
- 拖动一旦开始就锁定按钮：加减手指但未全部抬起继续拖动，全部抬起才释放。直接触摸位置取当前剩余手指中点并经原版坐标换算和发送；触控板继续调用原版 `_trackpadMove`，接触点集合变化只重设移动基准，不产生假位移。
- 多指 tap 已成立但只抬起部分手指时保留原 tap 的按钮和手指数：剩余手指移动转为同按键拖动，其余手指在点击时限内全部抬起则完成点击。
- 立即移动：
  - 单指直接触摸越过原版 tap 阈值后是原版左键拖动；单指滚动模式交给原版单指滚动。
  - 单指触控板继续原版相对指针移动，越过阈值只取消点击/长按资格。
  - 双指移动继续调用原版 `_twoFingerStart`/`_twoFingerMove`；在原版判定滚动或捏合前仍可点击或长按，一旦判定，接管给原版处理器。
  - 三指在候选态立即移动后直接进入中键拖动，之后减为二指或一指仍保持中键拖动直到全部抬起。
- 触控板 tap 点击后的接管：原版释放期限内，以第二次触摸开始时的手指数不大于第一次 tap 时的手指数为接管条件。接管后取消释放计时，保持第一次决定的按钮按下；第二次触摸移动越过原版 tap 阈值后使用第一次按钮进入拖动，接管后增减手指按拖动锁定规则处理。第二次触摸未移动即全部抬起时，释放第一次按钮，再按第二次触摸开始时的手指数执行一次正常点击。

### 复用原版机制

- RTS 直接调用原版：`_twoFingerStart`、`_twoFingerMove`、`_twoFinger.kind`、`_trackpadMove`、`_calculateTouchCoordinates`、`_sendMouseState`/`_sendRtsPointerState`、`buttonMask` 所有权语义。
- RTS 复制到自身文件的只有闭在原版处理器内部、没有可调用入口的短逻辑：`_armLongPress` 的迟到补偿、触控板 `moved` 更新循环、直接触摸 tap 时间/阈值和点击脉冲、触控板 tap 释放计时、`_forgetLiftedTouches` 的缺失判定。时间值由 `Input` 从原常量传入，不定义第二份。
- 原版双指判定滚动或捏合后，`Input` 的 `_rtsTakeOverTouch`/`_rtsTakeOverTrackpad` 将当前接触点接入原 `_activeTouches`/`_trackpadTouches`，保留原 `_twoFinger` 已累积的状态；此后事件直接走原处理器，加指、减指、触控板 handoff 和抬起均与原版一致。原接触点清空后 `_finishRtsDelegation` 退出接管。

### 测试

- 新增 `tests/tools/rts_gestures_audit.ts`，并注册到 `crates/xtask/src/suites/table.rs` 的 unit tier。

---

## 3. 侧栏刷新按钮

- Sidebar 头部 `header-controls` 中新增刷新按钮 `.refresh-button`，点击执行 `window.location.reload()`。
- 使用 `lucide-react` 的 `RefreshCw` 图标。
- 新增翻译键 `refreshPageTitle`（所有 locale）。
- 行为只在 sidebar 布局出现，不改变其他布局。

---

## 4. 统一全屏键盘锁

- 普通全屏（README 中 “Fullscreen”，按钮或 `Ctrl+Shift+F`）现在也请求键盘锁，与 gaming mode 使用同一机制：
  - `Input.enterFullscreen()` 向 `requestFullscreen` 传入 `_gamingFullscreenOptions()`。
  - `_onFullscreenChange()` 在进入任意全屏时调用 `requestKeyboardLock()`；指针锁仍只在 gaming mode 下开启。
  - `requestKeyboardLock()` 不再要求 `gamingMode`；只有 Keyboard Lock API 和 fullscreen `keyboardLock` 都不可用时，才在 gaming mode 下提示用户无法锁定键盘，普通全屏不弹此提示。
- 相关测试 `tests/tools/pointer_lock_audit.ts` 的断言已更新为：普通全屏锁定键盘但不锁指针。
- 原始 `docs/usage.md` 中对应的说明改动已撤回，行为以本文件为准，避免改上游文档。

---

## 5. 测试和审计

- 新增单元审计并注册到 `crates/xtask/src/suites/table.rs` 的 unit tier：
  - `tools/rts_keyboard_audit.ts`
  - `tools/rts_gestures_audit.ts`
- `tests/e2e/touch_controls.spec.ts` 增加 RTS 键盘检查，并在 Firefox 持久 profile 清理时加入 `rts_keyboard`。
- 相关已有测试的期望随上述行为调整：`tests/tools/pointer_lock_audit.ts`（统一全屏键盘锁）。

---

## 6. 上游同步检查清单

同步新上游时按以下顺序检查：

1. `web/selkies-web-core/lib/input.ts`：确认 `setPointerButton`、`_sendRtsPointerState` 和 `LONG_PRESS_MS`、`TRACKPAD_TAP_HOLD_MS` 导出仍在。
2. `web/selkies-web-core/selkies-ws-core.ts` 和 `selkies-wr-core.ts`：确认 `setRtsPointerButton` 消息处理仍在。
3. `web/selkies-dashboard/src/state/dashboard.tsx`、`layouts/actions.ts`、`panels/tools.tsx`、`layouts/sidebar/index.tsx`：确认 RTS 键盘状态/动作、sidebar 刷新按钮。
4. `web/selkies-dashboard/src/App.tsx`：确认 `<RtsKeyboard />` 仍挂载。
5. 新增文件 `rts-keyboard.ts`、`rts-keyboard.tsx`、`rts-keyboard.css` 和对应审计是否被上游同目录改动影响。
6. `web/selkies-dashboard/src/translations.ts`：确认 `rtsKeyboardTitle`、`rtsModeButtonTitle`、`refreshPageTitle` 在所有 locale 保留。
7. `tests/e2e/touch_controls.spec.ts`、`tests/tools/pointer_lock_audit.ts`、`crates/xtask/src/suites/table.rs`：确认测试入口和清理键没有被上游覆盖。
8. `web/selkies-web-core/lib/input.ts`：确认 RTS 手势字段、`setRtsGestureMode`、入口钩子、`_rtsTakeOverTouch`/`_rtsTakeOverTrackpad`/`_finishRtsDelegation` 和重置清理仍在。
9. `web/selkies-web-core/lib/rts-gestures.ts` 新增文件及 `tests/tools/rts_gestures_audit.ts` 是否被上游新增文件影响；确认 `setRtsGestureMode` 消息和 `rts_gestures` 键在 `selkies-ws-core.ts`、`selkies-wr-core.ts`、`touch-controls.ts` 保留。
10. `web/selkies-dashboard/src/translations.ts`：确认 `rtsGesturesTitle` 在所有 locale 保留。
