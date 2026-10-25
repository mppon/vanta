/** 工具块的展开状态由 MessagesBoard 持有，其余组件共享读取。 */
interface ToolVisibility {
  expanded: boolean
}

function createToolVisibility(initial = false): ToolVisibility {
  return { expanded: initial }
}

export {
  createToolVisibility,
  type ToolVisibility
}
