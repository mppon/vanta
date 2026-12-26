import {
  getKeybindings,
  KeybindingsManager,
  setKeybindings,
  TUI_KEYBINDINGS,
  type Keybinding,
  type KeybindingDefinitions
} from '@earendil-works/pi-tui'

/** 通过声明合并把 Vanta 自定义快捷键并入 pi-tui 的绑定表。 */
declare module '@earendil-works/pi-tui' {
  interface Keybindings {
    'vanta.app.quit': true
    'vanta.thinking.toggle': true
    'vanta.tools.toggle': true
    'vanta.image.paste': true
    'vanta.message.followUp': true
    'vanta.message.dequeue': true
  }
}

/** Vanta 自定义快捷键的默认绑定，随 pi-tui 内置绑定一起解析。 */
const VANTA_KEYBINDINGS: KeybindingDefinitions = {
  'vanta.app.quit': {
    defaultKeys: 'ctrl+c',
    description: 'Quit vanta'
  },
  'vanta.thinking.toggle': {
    defaultKeys: 'ctrl+t',
    description: 'Toggle thinking blocks'
  },
  'vanta.tools.toggle': {
    defaultKeys: 'ctrl+o',
    description: 'Toggle tool blocks'
  },
  'vanta.image.paste': {
    defaultKeys: process.platform === 'darwin'
      ? 'ctrl+v'
      : process.platform === 'win32'
        ? 'alt+v'
        : [],
    description: 'Paste an image path from the system clipboard'
  },
  'vanta.message.followUp': {
    defaultKeys: 'alt+enter',
    description: 'Queue follow-up message'
  },
  'vanta.message.dequeue': {
    defaultKeys: 'alt+up',
    description: 'Restore queued messages to editor'
  }
}

/**
 * 用内置绑定与自定义绑定共同初始化全局 keybindings。
 * pi-tui 组件在输入处理时按需读取全局实例，因此这里必须在任何组件处理输入之前执行。
 */
function setupKeybindings(): void {
  setKeybindings(new KeybindingsManager({ ...TUI_KEYBINDINGS, ...VANTA_KEYBINDINGS }))
}

setupKeybindings()

/** 判断一次输入是否命中指定快捷键，避免组件里散落硬编码的按键字面量。 */
function matchesBinding(data: string, keybinding: Keybinding): boolean {
  return getKeybindings().matches(data, keybinding)
}

export {
  matchesBinding,
  setupKeybindings
}
