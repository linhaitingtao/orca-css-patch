# orca-css-patch

给 Windows 版 Orca 加上用户 CSS 注入，并将原生窗口控制按钮的背景透明化。补丁只修改
`resources\app.asar` 里的 `out/main/index.js`，让 Orca 的桌面窗口加载
`%APPDATA%\orca\custom.css`，同时保留系统原生按钮和 Windows Snap Layouts。

- CSS 以 Electron 的 `user` origin 注入，`!important` 可以覆盖 Orca 自带样式。
- 只注入 Orca 自己的 `file://.../app.asar/out/renderer/*.html` 窗口，不注入内置浏览器标签页和外部网页。
- 修改 `custom.css` 后自动重新注入，不需要重启；新建或重新加载窗口时也会自动注入。
- 保留 Windows 原生最小化、最大化/还原和关闭按钮，但把 Electron
  `setTitleBarOverlay` 的背景色强制设为透明，图标颜色和高度仍跟随 Orca 原逻辑，
  让下方 CSS 毛玻璃直接透到按钮后面。
- 其他 `app.asar` 文件保持原字节不变。第一次打补丁时原文件备份为 `resources\app.asar.bak`。

这是非官方补丁，升级 Orca 后会被覆盖；升级后重新运行 `apply-css-patch.cmd` 即可。

## 用法

1. 完全退出 Orca。
2. 双击 `apply-css-patch.cmd`。
3. 双击 `sync-custom-css.cmd`，把仓库里的 `custom.css` 覆盖到
   `%APPDATA%\orca\custom.css`。
4. 重新打开 Orca。

已经运行时也可以直接双击 `sync-custom-css.cmd` 同步，补丁会自动重新注入，
不需要重启。也可以在终端中手动复制：

```powershell
Copy-Item .\custom.css "$env:APPDATA\orca\custom.css" -Force
```

还原原版时，完全退出 Orca 后双击 `restore-original.cmd`。

## 当前样式效果

仓库中的 `custom.css` 是当前使用的样式备份。这些效果只在启用 Backdrop
主题（`data-theme-background`）且未开启“减少视觉效果”时生效：

- 去掉原生聊天区强制叠加的 80% 灰色蒙层，同时保留输入框、代码块和卡片自己的背景。
- 工作区起始页只保留文字、按钮和快捷键等前景内容，页面与其外层工作区表面完全透明，
  让背景壁纸直接透出；顶部标签栏和标题栏沿用统一的毛玻璃效果。
- 通过 `--shell-card-inset: 0px` 收起工作区外壳的内边距，而不是覆盖 `margin`、`padding`
  或右栏负边距，避免影响应用栏和整体布局。
- 为顶部标签栏、标题栏、左侧工作区和右侧边栏提供透明毛玻璃效果。固定状态下的统一玻璃层
  使用 `rgb(18 18 22 / 30%)`、`blur(18px)` 和 `saturate(125%)`。
- 底部状态栏 `[data-orca-status-bar]` 直接挂载在 `.app-layout` 下，不属于 `[data-shell-card]`；
  现在单独复用同一组固定玻璃参数，起始页、工作区和其他桌面窗口都不再留下不透明的整条底栏。
- 将应用栏、左侧工作区及标题区域合并为一层连续的玻璃；内部子区域保持透明，项目操作区、
  活动高亮和边框改用半透明颜色，避免出现孤立的深色矩形或横条。
- 右侧边栏的活动栏与内容面板共用外层连续玻璃，内部面板卡片保持透明，避免出现不透明底块。
- 右侧边栏内页自行绘制的 `bg-sidebar` 根表面也会透明化，覆盖“智能体”等会话历史页面。
- 设置页外层沿用顶部栏的同一组毛玻璃参数，并清掉设置导航和内容容器的独立不透明底色，
  让设置页与顶部应用栏保持连续；设置分组卡片和表单控件仍保留自己的可读背景。
- Backdrop 设置页运行在独立插件 guest 文档中，宿主会放开 webview 背景；本地 Backdrop 插件的
  `panel/panel.css` 同时把 `body` 改为透明，并让底部操作栏保持半透明。
- 修复左侧工作区折叠后顶部按钮消失的问题：为 `backdrop-filter` 形成的折叠左栏堆叠上下文
  提升层级，同时覆盖应用栏隐藏时的零宽左栏和应用栏保留时的 40px 左栏，避免标签页区域
  遮挡顶部浮动控制按钮。
- 项目区吸顶标题保持透明，不额外叠加背景模糊，避免嵌套玻璃在项目标题后方产生深色矩形块。
- 自动隐藏的应用栏悬停在内容之上，使用 `blur(24px)` 和 `saturate(110%)` 的独立浮层，
  并按主题区分底色：深色模式保持 `rgb(16 17 22 / 84%)`，浅色模式改用
  `rgb(255 255 255 / 88%)` 的白色半透明底，同时搭配对应主题的细边框与阴影，避免在
  浅色模式中沿用深色底。
- 右上角三大金刚继续由 Electron/Windows 原生绘制，因此不属于网页 DOM；主进程补丁只把
  它们的背景改为 `#00000000`，悬停和 Snap Layouts 仍由系统处理。

这些样式只控制 Orca 渲染层中的透明度和背景模糊，不会改变 Electron 原生窗口的
Windows Acrylic/Mica 材质，也不会产生桌面透显。

需要调整玻璃强度时，主要修改 `custom.css` 中的两组参数：

| 区域 | 底色 | 模糊 | 饱和度 |
| --- | --- | --- | --- |
| 固定顶部栏、左右侧栏与底部状态栏统一玻璃 | `rgb(18 18 22 / 30%)` | `18px` | `125%` |
| 自动隐藏的浮动应用栏（深色模式） | `rgb(16 17 22 / 84%)` | `24px` | `110%` |
| 自动隐藏的浮动应用栏（浅色模式） | `rgb(255 255 255 / 88%)` | `24px` | `110%` |

## 开发

```powershell
node --test
```

测试使用合成的 asar，覆盖打补丁、重复执行、备份、还原、锚点不匹配，
以及模拟 Electron 窗口的 CSS 注入和热更新。

## 许可证

本项目采用 [MIT License](LICENSE)。
