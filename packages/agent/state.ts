type AgentStatus = 'idle' | 'running'

class AgentBusyError extends Error {
  constructor(message = 'Agent is already running.') {
    super(message)
    this.name = 'AgentBusyError'
  }
}

class AgentState {
  private status: AgentStatus = 'idle'

  public get isRunning() {
    return this.status === 'running'
  }

  public start() {
    if (this.status === 'running') throw new AgentBusyError()
    this.status = 'running'
  }

  public finish() {
    this.status = 'idle'
  }
}

export {
  AgentBusyError,
  AgentState,
  type AgentStatus
}
