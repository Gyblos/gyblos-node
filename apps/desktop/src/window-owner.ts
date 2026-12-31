export interface WindowOwner {
  contents: unknown;
  mainFrame(): unknown;
  destroyed(): boolean;
}
export interface FrameSender {
  sender: unknown;
  senderFrame: unknown;
}
