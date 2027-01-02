/** 思考块的展开状态由 MessagesBoard 持有，其余组件只读取这一份真源。 */
interface ThinkingVisibility {
  expanded: boolean
}

function createThinkingVisibility(initial = false): ThinkingVisibility {
  return { expanded: initial }
}

export {
  createThinkingVisibility,
  type ThinkingVisibility
}
