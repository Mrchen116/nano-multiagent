import {desktopHttp, desktopHistorySocketRequest, desktopHistorySocketReply} from "@nano/product-contracts/desktop-http";
import {desktopHistoryApi} from "./desktop-api";

type Reader = Pick<typeof desktopHistoryApi, "state" | "read">;
type Pending = {resolve:(value:unknown)=>void;reject:(error:Error)=>void};

/** Read-only local connection, independent of the WebView's pool of IM proxy HTTP requests. */
export class DesktopHistoryReader implements Reader {
  private connection?: WebSocket;
  private connecting?: Promise<WebSocket>;
  private requests = new Map<number,Pending>();
  private sequence = 0;

  private connect() {
    if (this.connecting) return this.connecting;
    const url = new URL(desktopHttp.readHistorySocket.path,window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.connection = socket;
    this.connecting = new Promise<WebSocket>((resolve,reject) => {
      socket.onopen = () => resolve(socket);
      socket.onmessage = ({data}) => {
        const reply = desktopHistorySocketReply.parse(JSON.parse(data));
        const call = this.requests.get(reply.seq);
        this.requests.delete(reply.seq);
        if (reply.status === 200) call?.resolve(reply.result);
        else call?.reject(new Error("Desktop history context unavailable"));
      };
      socket.onerror = () => reject(new Error("Desktop history connection failed"));
      socket.onclose = () => {
        reject(new Error("Desktop history connection closed"));
        if (this.connection !== socket) return;
        this.connecting = undefined;
        this.connection = undefined;
        this.rejectPending();
      };
    });
    return this.connecting;
  }

  private async request<T>(body:Record<string,unknown>, schema:{parse(value:unknown):T}) {
    const socket = await this.connect();
    if (socket.readyState !== WebSocket.OPEN) throw new Error("Desktop history connection closed");
    const seq = ++this.sequence;
    const result = new Promise<unknown>((resolve,reject) => {
      this.requests.set(seq,{resolve,reject});
      try { socket.send(JSON.stringify(desktopHistorySocketRequest.parse({...body,seq}))); }
      catch (error) { this.requests.delete(seq); reject(error); }
    });
    return schema.parse(await result);
  }

  state() { return this.request({action:"state"},desktopHttp.readHistoryState.response).catch(() => desktopHistoryApi.state()); }
  read(generation:string,conversation_id:string,root_id:string|null) {
    return this.request({action:"read",generation,conversation_id,root_id},desktopHttp.readHistoryRead.response)
      .catch(() => desktopHistoryApi.read(generation,conversation_id,root_id));
  }

  private rejectPending() {
    for (const req of this.requests.values()) req.reject(new Error("Desktop history connection closed"));
    this.requests.clear();
  }
  close() {
    this.rejectPending();
    this.connection?.close();
    this.connection = undefined;
    this.connecting = undefined;
  }
}
