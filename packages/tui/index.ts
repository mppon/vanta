import {
  type TUI,
  type EditorTheme,
  Text,
  Editor,
  Container,
  ProcessTerminal,
  TuiMainScreen,
  matchesKey
} from "@earendil-works/pi-tui";
import type { VantaAgent } from "../agent";

class VantaUI {
  private tui: TUI
  private messages: Text
  private editor: Editor
  private transcript: string

  constructor(agent: VantaAgent) {
    const terminal = new ProcessTerminal();
    this.tui = new TuiMainScreen(terminal);
    const container = new Container();
    this.transcript = "Vanta Agent\n\nYou can start a conversation below.";
    this.messages = new Text(this.transcript);
    const editorTheme: EditorTheme = {
      borderColor: (text) => text,
      selectList: {
        selectedPrefix: (text) => text,
        selectedText: (text) => text,
        description: (text) => text,
        scrollInfo: (text) => text,
        noMatch: (text) => text,
      },
    };

    this.editor = new Editor(this.tui, editorTheme);
    container.addChild(this.messages);
    container.addChild(this.editor);
    this.tui.addChild(container);

    this.tui.addInputListener((data) => {
      if (matchesKey(data, 'ctrl+c')) {
        this.tui.stop();
      }
    });

    this.editor.onSubmit = (value: string) => {
      const prompt = value.trim();
      if (!prompt || this.editor.disableSubmit) return;

      this.editor.setText("");
      this.editor.disableSubmit = true;
      void this.runAgent(agent, prompt);
    };

    this.tui.setFocus(this.editor);
    this.tui.start();
  }

  private async runAgent(agent: VantaAgent, prompt: string): Promise<void> {
    this.appendMessage("You", prompt);
    this.appendMessage("Assistant", "");

    try {
      for await (const event of agent.run(agent.createUserMessages(prompt))) {
        if (event.type === "text" || event.type === "thinking") {
          this.appendMessage("Assistant", event.content, true);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.appendMessage("Assistant", `Error: ${message}`, true);
    } finally {
      this.editor.disableSubmit = false;
      this.tui.requestRender();
    }
  }

  private appendMessage(role: string, content: string, updateLast = false): void {
    this.transcript = updateLast
      ? `${this.transcript}${content}`
      : `${this.transcript}\n\n${role}: ${content}`;
    this.messages.setText(this.transcript);
    this.tui.requestRender();
  }
}

export {
  VantaUI
}