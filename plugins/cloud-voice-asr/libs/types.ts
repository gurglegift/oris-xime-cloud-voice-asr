// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

/** 内部引擎标识 */
export type EngineId = 'doubao' | 'qwen' | 'ifly' | 'baidu';

/** 标点展示模式 */
export type PunctuationMode =
  | '保留所有标点'
  | '句末不加句号'
  | '句末不加标点';

/** 音频流会话生命周期阶段 */
export type StreamStage =
  | 'idle'
  | 'preparing'
  | 'connecting'
  | 'handshaking'
  | 'streaming'
  | 'finishing'
  | 'closed';

/** 引擎回调接口 */
export interface EngineCallbacks {
  onPartial(text: string): void;
  onFinal(text: string): Promise<void> | void;
  onError(message: string): void;
}

/** 统一云端 ASR 引擎会话接口 */
export interface EngineSession {
  start(callbacks: EngineCallbacks): Promise<boolean>;
  feed(pcm: Uint8Array): Promise<void>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
  onWsOpen?(): Promise<void> | void;
  onWsMessage?(text: string): Promise<void> | void;
  onWsBinary?(data: Uint8Array): Promise<void> | void;
  onWsError?(message: string): Promise<void> | void;
  onWsClose?(): Promise<void> | void;
}

/** 最终文本格式化选项 */
export interface TextFormatOptions {
  smartPolish: boolean;
  punctuationMode: PunctuationMode;
  shortNoPunct: number;
  hotwords: string;
}

/** 最近一次设备标识自动更换记录 */
export interface DeviceRotationInfo {
  engine: EngineId;
  oldId: string;
  newId: string;
  timeUtc: string;
  reason: string;
}
