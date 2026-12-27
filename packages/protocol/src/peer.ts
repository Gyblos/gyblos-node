interface PeerId {
  toString(): string;
}

export abstract class PeerConnectionError extends Error {
  abstract readonly retryable: boolean;
}

export interface PeerAddress {
  id(): PeerId;
  relayUrl(): string | null;
  directAddresses(): string[];
  readonly httpsOrigin?: string;
  readonly irohAvailable?: boolean;
}

export interface PeerStream {
  recv: {
    read(max: number): Promise<number[]>;
    readExact(size: number): Promise<number[]>;
    readToEnd(limit: number): Promise<number[]>;
    stop(code: bigint): Promise<void>;
  };
  send: {
    writeAll(bytes: number[]): Promise<void>;
    finish(): Promise<void>;
    reset(code: bigint): Promise<void>;
  };
}

interface PeerPath {
  isSelected: boolean;
  isIp: boolean;
  isRelay: boolean;
  isHttps?: true;
  remoteAddr: string;
}

export interface PeerConnection {
  alpn(): number[];
  remoteId(): PeerId;
  paths(): PeerPath[];
  closed(): Promise<string>;
  closeReason(): string | null;
  close(code: bigint, reason: number[]): void;
}

export interface BuyerConnection extends PeerConnection {
  openBi(): Promise<PeerStream>;
}

export interface SellerConnection extends PeerConnection {
  acceptBi(): Promise<PeerStream>;
  setReceiveWindow(count: bigint): void;
  setMaxConcurrentBiStreams(count: bigint): void;
  setMaxConcurrentUniStreams(count: bigint): void;
}

export interface PeerSource {
  kind: string;
  addr?: string;
  endpointId?: string;
  description?: string;
}

export interface PeerIncoming {
  remoteAddr(): Promise<PeerSource>;
  remoteAddrValidated(): Promise<boolean>;
  accept(): Promise<{ connect(): Promise<SellerConnection> }>;
  refuse(): Promise<void>;
  retry(): Promise<void>;
  ignore(): Promise<void>;
}

interface NetworkEndpoint {
  id(): PeerId;
  boundSockets(): string[];
  close(): Promise<void>;
}

export interface BuyerEndpoint extends NetworkEndpoint {
  connect(address: PeerAddress, alpn: number[]): Promise<BuyerConnection>;
}

export interface SellerEndpoint extends NetworkEndpoint {
  addr(): PeerAddress;
  online(): Promise<void>;
  acceptNext(): Promise<PeerIncoming | null>;
}
