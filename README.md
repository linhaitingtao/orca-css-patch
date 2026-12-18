# orca-css-patch

给 Windows 版 Orca 加上用户 CSS 注入。补丁只修改 `resources\app.asar` 里的
`out/main/index.js`，让 Orca 的桌面窗口加载 `%APPDATA%\orca\custom.css`。

- CSS 以 Electron 的 `user` origin 注入，`!important` 可以覆盖 Orca 自带样式。
- 只注入 Orca 自己的 `file://.../app.asar/out/renderer/*.html` 窗口，不注入内置浏览器标签页和外部网页。
- 修改 `custom.css` 后自动重新注入，不需要重启；新建或重新加载窗口时也会自动注入。
- 其他 `app.asar` 文件保持原字节不变。第一次打补丁时原文件备份为 `resources\app.asar.bak`。

这是非官方补丁，升级 Orca 后会被覆盖；升级后重新运行 `apply-css-patch.cmd` 即可。

## 用法

1. 完全退出 Orca。
2. 双击 `apply-css-patch.cmd`。
3. 把需要的样式写进 `%APPDATA%\orca\custom.css`。
4. 重新打开 Orca。

还原原版时，完全退出 Orca 后双击 `restore-original.cmd`。

## 消除 Backdrop 的灰色聊天蒙层

Orca 的原生聊天区会强制叠加至少 80% 的 `--chat-canvas`。在
`%APPDATA%\orca\custom.css` 中加入：

```css
:root[data-theme-background]
  :is([data-terminal-chat-pane], [data-structured-agent-session-overlay-tab-id], [data-room-overlay-tab-id])
  [data-native-chat-root] {
  background-color: transparent !important;
}
```

输入框、代码块和卡片仍有自己的背景色，只有铺满整个聊天区的灰色蒙层会被去掉。

## 开发

```powershell
node --test
```

测试使用合成的 asar，覆盖打补丁、重复执行、备份、还原、锚点不匹配，
以及模拟 Electron 窗口的 CSS 注入和热更新。
