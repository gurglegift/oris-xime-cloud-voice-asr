// Copyright (c) 2026 gurglegift | License: Non-Commercial License (see LICENSE) | https://github.com/gurglegift/oris-xime-cloud-voice-asr

declare const plugin: typeof import('./main').default;

let activeHttpHandler: (
  req: XimeTestMockRequest,
  url: string,
) => XimeTestMockResponse | Promise<XimeTestMockResponse> = () => ({
  status: 404,
  text: 'unexpected http request',
});

__ximeMock.addHttpResponse('POST', () => true, (req, url) => activeHttpHandler(req, url));

async function resetTestEnv(): Promise<void> {
  plugin._test.setFinalFormatter(null);
  await plugin.speech?.cancel();
  for (const k of host.config.keys()) {
    host.config.remove(k);
  }
  __ximeMock.asrEvents.length = 0;
  __ximeMock.httpRequests.length = 0;
  __ximeMock.resetClock();
  activeHttpHandler = () => ({ status: 404, text: 'unexpected http request' });
}

async function triggerWsOpen(): Promise<void> {
  await Promise.resolve(plugin.ws?.onOpen?.());
}

async function triggerWsMessage(text: string): Promise<void> {
  await Promise.resolve(plugin.ws?.onMessage?.(text));
}

async function triggerWsBinary(data: Uint8Array): Promise<void> {
  await Promise.resolve(plugin.ws?.onBinary?.(data));
}

async function triggerWsError(msg: string): Promise<void> {
  await Promise.resolve(plugin.ws?.onError?.(msg));
}

async function triggerWsClose(): Promise<void> {
  await Promise.resolve(plugin.ws?.onClose?.());
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function assertThrowsWithMessage(
  fn: () => void,
  expectedMsg: string,
  ErrorCtor?: new (...args: never[]) => Error,
): void {
  let caught: unknown = null;
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    caught = err;
  }
  assert.ok(threw, `expected error "${expectedMsg}" to be thrown`);
  if (ErrorCtor) {
    assert.ok(caught instanceof ErrorCtor, `expected ${ErrorCtor.name}`);
  }
  const msg = caught instanceof Error ? caught.message : String(caught);
  assert.equal(msg, expectedMsg);
}

function makeDoubaoSpec() {
  return {
    manufacturer: 'google',
    deviceModel: 'Pixel 8a',
    androidRelease: '15',
    sdkInt: '35',
    buildId: 'AP3A.241105.007',
    screenSize: '1080*2400',
    densityDpi: '420',
  };
}

function makeDoubaoResp(event: string, status: number, message = '', result = ''): Uint8Array {
  const w = new plugin._test.WireWriter().writeString(4, event).writeVarint(5, status);
  if (message) w.writeString(6, message);
  if (result) w.writeString(7, result);
  return w.finish();
}

function makeBaiduDownFrame(typ: number, obj: unknown): Uint8Array {
  const raw = new TextEncoder().encode(JSON.stringify(obj));
  const lenBytes = plugin._test.writeU32LE(raw.length + 1);
  return plugin._test.mergeBytes([lenBytes, new Uint8Array([typ]), raw]);
}

// 1. 基础契约与设置表单完整
test('基础契约与设置表单完整', async () => {
  await resetTestEnv();
  assert.equal(plugin.speech?.isConfigured?.(), true);
  const configured = await plugin.speech?.configure();
  assert.equal(configured, true);

  const schema = plugin.settings?.schema() || [];
  assert.equal(schema.length, 7);
  const keys = schema.map((n) => n.key);
  assert.deepEqual(keys, [
    'engine',
    'punctuationMode',
    'shortNoPunct',
    'smartPolish',
    'hotwords',
    'viewDeviceIds',
    'resetDevices',
  ]);

  assert.equal(schema[0].type, 'select');
  assert.equal(schema[0].defaultValue, '豆包（云端 API）');
  assert.deepEqual(schema[0].options, [
    '豆包（云端 API）',
    '千问（云端 API）',
    '讯飞（云端 API）',
    '百度（云端 API）',
  ]);
  const engineHelp = schema[0].helpText || '';
  assert.ok(engineHelp.includes('内置第三方客户端接入参数'));
  assert.ok(engineHelp.includes('非官方方式调用'));
  assert.ok(engineHelp.includes('服务条款'));
  assert.ok(engineHelp.includes('录音与模拟设备标识将发送至所选云端服务提供方'));
  assert.ok(engineHelp.includes('约 30 秒'));

  assert.equal(schema[1].type, 'select');
  assert.equal(schema[1].defaultValue, '保留所有标点');
  assert.deepEqual(schema[1].options, [
    '保留所有标点',
    '句末不加句号',
    '句末不加标点',
  ]);
  assert.ok((schema[1].helpText || '').includes('Xime v3.6.0+'));

  assert.equal(schema[2].type, 'number');
  assert.equal(schema[2].defaultValue, '0');

  assert.equal(schema[3].type, 'switch');
  assert.equal(schema[3].defaultValue, 'false');
  assert.ok((schema[3].helpText || '').includes('ime.oceancloudapi.com'));

  assert.equal(schema[4].type, 'textarea');
  assert.equal(schema[4].defaultValue, '');

  assert.equal(schema[5].type, 'button');
  assert.equal(schema[5].helpText, '当前设备标识：豆包=未分配，千问=未分配，百度=未分配');

  assert.equal(schema[6].type, 'button');
  assert.ok(schema[6].confirm !== undefined);
  assert.ok(
    typeof schema[6].confirm?.title === 'string' && schema[6].confirm.title.trim().length > 0,
  );
  assert.ok(
    typeof schema[6].confirm?.message === 'string' && schema[6].confirm.message.trim().length > 0,
  );
  assert.ok(typeof schema[6].helpText === 'string' && schema[6].helpText.trim().length > 0);
});

// 2. 设备标识查看、重置与变更记录回显
test('设备标识查看、重置与变更记录回显', async () => {
  await resetTestEnv();
  const emptyReset = plugin.resetDevices();
  assert.ok(emptyReset.includes('没有已缓存的设备标识'));
  const emptyView = plugin.viewDeviceIds();
  assert.equal(emptyView, '当前设备标识：豆包=未分配，千问=未分配，百度=未分配');
  const schemaBefore = plugin.settings?.schema() || [];
  assert.equal(schemaBefore[5].helpText, '当前设备标识：豆包=未分配，千问=未分配，百度=未分配');

  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({
      did: '7123456789012345',
      spec: makeDoubaoSpec(),
    }),
  );
  __ximeMock.setConfig('qwen_utdid', 'XM1234567890ABCDEFGH');
  __ximeMock.setConfig('baidu_cuid', 'ABCDEF1234567890|XYZUVW');
  __ximeMock.setConfig(
    'last_device_rotation',
    JSON.stringify({
      engine: 'doubao',
      oldId: '7000000000000001',
      newId: '7123456789012345',
      timeUtc: '20261203T152600Z',
      reason: 'TaskFailed 403',
    }),
  );

  const viewMsg = plugin.viewDeviceIds();
  assert.ok(viewMsg.includes('豆包=7123...2345'));
  assert.ok(viewMsg.includes('千问=XM12...EFGH'));
  assert.ok(viewMsg.includes('百度=ABCD...ZUVW'));
  assert.ok(viewMsg.includes('最近自动更换：豆包 7000...0001 -> 7123...2345（UTC 20261203T152600Z）'));

  const schema = plugin.settings?.schema() || [];
  assert.ok((schema[0].helpText || '').includes('最近设备标识变更：豆包 7000...0001 -> 7123...2345（UTC 20261203T152600Z）'));
  assert.equal(schema[5].helpText, viewMsg);

  const resetMsg = plugin.resetDevices();
  assert.ok(resetMsg.includes('已清除缓存的设备标识'));
  assert.ok(resetMsg.includes('豆包=7123...2345'));
  assert.ok(resetMsg.includes('千问=XM12...EFGH'));
  assert.ok(resetMsg.includes('百度=ABCD...ZUVW'));
  assert.equal(host.config.get('doubao_device'), null);
  assert.equal(host.config.get('qwen_utdid'), null);
  assert.equal(host.config.get('baidu_cuid'), null);
  assert.equal(host.config.get('last_device_rotation'), null);

  const schemaAfterReset = plugin.settings?.schema() || [];
  assert.ok(!(schemaAfterReset[0].helpText || '').includes('最近设备标识变更'));
  assert.equal(
    schemaAfterReset[5].helpText,
    '当前设备标识：豆包=未分配，千问=未分配，百度=未分配',
  );
});

// 3. 公共库 WireWriter / AES-128-CBC / HTTP 日期 / RFC3986 / 字节工具基础校验
test('公共库 WireWriter / AES-128-CBC / HTTP 日期 / RFC3986 / 字节工具基础校验', async () => {
  await resetTestEnv();
  const {
    WireWriter,
    decodeWireMessage,
    firstInt32,
    firstUint64,
    firstBytes,
    firstText,
    encryptAes128Cbc,
    formatHttpDate,
    encodeRfc3986,
    copySlice,
    mergeBytes,
    writeU32LE,
    readU32LE,
  } = plugin._test;

  // WireWriter + decodeWireMessage 读写字符串、int32、uint64、嵌套消息与键值对
  const raw = new WireWriter()
    .writeString(4, 'TaskFailed')
    .writeVarint(5, -2)
    .writeVarint(9, 1764777600000)
    .writeMessage(6, (nested) => {
      nested.writeString(1, 'inner-text').writeVarint(2, 42);
    })
    .writeStringEntry(10, 'k', 'v')
    .finish();
  const parsed = decodeWireMessage(raw);
  assert.equal(firstText(parsed, 4), 'TaskFailed');
  assert.equal(firstInt32(parsed, 5), -2);
  assert.equal(firstUint64(parsed, 9), 1764777600000n);

  const nestedBytes = firstBytes(parsed, 6);
  assert.ok(nestedBytes !== null);
  const nestedFields = decodeWireMessage(nestedBytes!);
  assert.equal(firstText(nestedFields, 1), 'inner-text');
  assert.equal(firstInt32(nestedFields, 2), 42);

  const entryBytes = firstBytes(parsed, 10);
  assert.ok(entryBytes !== null);
  const entryFields = decodeWireMessage(entryBytes!);
  assert.equal(firstText(entryFields, 1), 'k');
  assert.equal(firstText(entryFields, 2), 'v');

  // NIST FIPS 197 Appendix B / SP 800-38A F.2.1 标准 AES-128-CBC 向量
  const nistKey = hexToBytes('2b7e151628aed2a6abf7158809cf4f3c');
  const nistIv = hexToBytes('000102030405060708090a0b0c0d0e0f');
  const nistPlain = hexToBytes('6bc1bee22e409f96e93d7e117393172a');
  const nistEnc = encryptAes128Cbc(nistKey, nistIv, nistPlain);
  assert.equal(nistEnc.length, 32);
  assert.equal(
    host.crypto.hex(nistEnc.subarray(0, 16)).toLowerCase(),
    '7649abac8119b246cee98e9b12e9197d',
  );

  // 22 字节明文经 PKCS#7 填充应产生 32 字节密文
  const enc22 = encryptAes128Cbc(nistKey, nistIv, new Uint8Array(22).fill(0x41));
  assert.equal(enc22.length, 32);

  // 非法密钥或 IV 长度抛 RangeError
  assertThrowsWithMessage(
    () => encryptAes128Cbc(new Uint8Array(15), nistIv, nistPlain),
    'AES-128 key must be 16 bytes',
    RangeError,
  );
  assertThrowsWithMessage(
    () => encryptAes128Cbc(nistKey, new Uint8Array(17), nistPlain),
    'AES-128 IV must be 16 bytes',
    RangeError,
  );

  // HTTP 日期格式化与基础 RFC3986
  assert.equal(formatHttpDate(1764775560), 'Wed, 03 Dec 2025 15:26:00 GMT');
  assert.equal(encodeRfc3986('a b/中-_.~'), 'a%20b%2F%E4%B8%AD-_.~');

  // writeU32LE / readU32LE 及其越界 RangeError
  const le = writeU32LE(0x12345678);
  assert.equal(readU32LE(le, 0), 0x12345678);
  assertThrowsWithMessage(() => readU32LE(le, -1), 'uint32le read out of bounds', RangeError);
  assertThrowsWithMessage(() => readU32LE(le, 1), 'uint32le read out of bounds', RangeError);
  assertThrowsWithMessage(() => readU32LE(le, 0.5), 'uint32le read out of bounds', RangeError);

  // copySlice 独立底层 ArrayBuffer 与 mergeBytes
  const sub = le.subarray(1, 3);
  const copied = copySlice(sub);
  assert.equal(copied.length, 2);
  assert.equal(copied.byteOffset, 0);
  assert.equal(copied.buffer.byteLength, 2);

  const merged = mergeBytes([new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]);
  assert.deepEqual(Array.from(merged), [1, 2, 3, 4, 5]);
});

// 4. 豆包引擎：匿名注册、两步握手、PCM 分片、prebuffer 冲刷与二遍精修
test('豆包引擎：匿名注册、两步握手、PCM 分片、prebuffer 冲刷与二遍精修', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  let regCalls = 0;
  activeHttpHandler = (req, url) => {
    if (url.startsWith('https://log-klink.zijieapi.com/service/2/device_register/?')) {
      regCalls++;
      assert.equal(req.method, 'POST');
      const bodyObj = JSON.parse(req.text || '{}') as {
        magic_tag?: string;
        header?: Record<string, unknown>;
      };
      assert.equal(bodyObj.magic_tag, 'ss_app_log');
      assert.equal(bodyObj.header?.aid, '401734');
      assert.equal(bodyObj.header?.app_name, 'oime');
      return {
        status: 200,
        text: JSON.stringify({ device_id_str: '123456789012345' }),
      };
    }
    return { status: 404, text: 'not found' };
  };

  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=123456789012345',
  );

  const started = await plugin.speech?.start();
  const wsOffset = __ximeMock.sentWs.length;
  assert.equal(started, true);
  assert.equal(regCalls, 1);

  const savedDev = host.config.getJson<{ did: string; spec: Record<string, string> }>('doubao_device');
  assert.ok(savedDev !== null);
  assert.equal(savedDev?.did, '123456789012345');
  assert.ok(typeof savedDev?.spec?.manufacturer === 'string' && savedDev.spec.manufacturer.length > 0);
  assert.ok(typeof savedDev?.spec?.deviceModel === 'string' && savedDev.spec.deviceModel.length > 0);

  // 握手前缓冲两段 PCM（总 4000B）
  await plugin.speech?.feed(new Uint8Array(2000).fill(1));
  await plugin.speech?.feed(new Uint8Array(2000).fill(2));
  assert.equal(__ximeMock.sentWs.slice(wsOffset).length, 0);

  await triggerWsOpen();
  const wsAfterOpen = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(wsAfterOpen.length, 1);
  const startTaskFields = plugin._test.decodeWireMessage(
    (wsAfterOpen[0] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(startTaskFields, 5), 'StartTask');

  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  const wsAfterTask = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(wsAfterTask.length, 2);
  const startSessFields = plugin._test.decodeWireMessage(
    (wsAfterTask[1] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(startSessFields, 5), 'StartSession');
  const sessJson = JSON.parse(plugin._test.firstText(startSessFields, 6));
  assert.equal(sessJson.audio_info.format, 'pcm');
  assert.equal(sessJson.audio_info.sample_rate, 16000);

  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));
  // 4000B prebuffer -> 立刻发 1 帧 3200B (flag=1)，余 800B
  const wsAfterSession = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(wsAfterSession.length, 3);
  const f0 = plugin._test.decodeWireMessage(
    (wsAfterSession[2] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(f0, 5), 'TaskRequest');
  assert.equal(plugin._test.firstInt32(f0, 9), 1);
  assert.equal(plugin._test.firstBytes(f0, 7)?.length, 3200);

  // 再喂 2400B -> 凑齐第 2 帧 3200B (flag=3)
  await plugin.speech?.feed(new Uint8Array(2400).fill(3));
  const wsAfterFeed = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(wsAfterFeed.length, 4);
  const f1 = plugin._test.decodeWireMessage(
    (wsAfterFeed[3] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstInt32(f1, 9), 3);

  // 推送两段识别结果（英文+英文带空格，中文二遍精修无多余空格）
  await triggerWsBinary(
    makeDoubaoResp(
      'TaskResponse',
      20000000,
      '',
      JSON.stringify({
        results: [
          { index: 0, text: 'Hello', is_interim: false, is_vad_finished: true },
          { index: 1, text: 'world', is_interim: true },
        ],
      }),
    ),
  );
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'partial');
  assert.equal(__ximeMock.asrEvents[0].text, 'Hello world');

  await plugin.speech?.stop();
  const wsAfterStop = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(wsAfterStop.length, 6);
  const lastFrame = plugin._test.decodeWireMessage(
    (wsAfterStop[4] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstInt32(lastFrame, 9), 9);
  const finSess = plugin._test.decodeWireMessage(
    (wsAfterStop[5] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(finSess, 5), 'FinishSession');

  await triggerWsBinary(
    makeDoubaoResp(
      'SessionFinished',
      20000000,
      '',
      JSON.stringify({
        results: [
          { index: 0, text: 'Hello', extra: { nonstream_result: true } },
          { index: 1, text: '世界。', extra: { nonstream_result: true } },
        ],
      }),
    ),
  );
  const lastEvt = __ximeMock.asrEvents[__ximeMock.asrEvents.length - 1];
  assert.equal(lastEvt.type, 'final');
  assert.equal(lastEvt.text, 'Hello世界。');
});

// 5. 豆包引擎：握手前极短语音 stopPending 乱序保护
test('豆包引擎：握手前极短语音 stopPending 乱序保护', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({ did: '555666777888', spec: makeDoubaoSpec() }),
  );
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=555666777888',
  );

  await plugin.speech?.start();
  const wsOffset = __ximeMock.sentWs.length;
  await triggerWsOpen();
  assert.equal(__ximeMock.sentWs.slice(wsOffset).length, 1); // StartTask

  // WS 已连上但尚未收到 SessionStarted 时先 feed 再 stop
  await plugin.speech?.feed(new Uint8Array(1000).fill(9));
  await plugin.speech?.stop();
  assert.equal(__ximeMock.sentWs.slice(wsOffset).length, 1);

  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));

  const sent = __ximeMock.sentWs.slice(wsOffset);
  // StartTask, StartSession, TaskRequest(1000B flag=1), TaskRequest(LAST flag=9), FinishSession
  assert.equal(sent.length, 5);
  const fAudio = plugin._test.decodeWireMessage(
    (sent[2] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstInt32(fAudio, 9), 1);
  assert.equal(plugin._test.firstBytes(fAudio, 7)?.length, 1000);
  const fLast = plugin._test.decodeWireMessage(
    (sent[3] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstInt32(fLast, 9), 9);
  const fFin = plugin._test.decodeWireMessage(
    (sent[4] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(fFin, 5), 'FinishSession');
});

// 6. 豆包引擎：握手失败自动更换设备标识重试（保留 prebuffer）与二次失败明确告知
test('豆包引擎：握手失败自动更换设备标识重试（保留 prebuffer）与二次失败明确告知', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({ did: '1111111111111', spec: makeDoubaoSpec() }),
  );
  activeHttpHandler = () => ({
    status: 200,
    text: JSON.stringify({ device_id_str: '2222222222222' }),
  });
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=1111111111111',
  );
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=2222222222222',
  );

  await plugin.speech?.start();
  await plugin.speech?.feed(new Uint8Array(3200).fill(5));

  // 首次握手失败 -> 清旧设备、保留 prebuffer、自动注册新 did 并重连
  await triggerWsError('handshake 403');
  const wsOffset = __ximeMock.sentWs.length;
  assert.equal(__ximeMock.asrEvents.length, 0);

  const newDev = host.config.getJson<{ did: string }>('doubao_device');
  assert.equal(newDev?.did, '2222222222222');
  const rot = host.config.getJson<{ engine: string; oldId: string; newId: string; timeUtc: string }>(
    'last_device_rotation',
  );
  assert.ok(rot !== null);
  assert.equal(rot?.engine, 'doubao');
  assert.equal(rot?.oldId, '1111111111111');
  assert.equal(rot?.newId, '2222222222222');

  await triggerWsOpen();
  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));
  const sent = __ximeMock.sentWs.slice(wsOffset);
  const lastAudio = plugin._test.decodeWireMessage(
    (sent[sent.length - 1] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(lastAudio, 5), 'TaskRequest');
  assert.equal(plugin._test.firstBytes(lastAudio, 7)?.length, 3200);

  await triggerWsBinary(
    makeDoubaoResp('SessionFinished', 20000000, '', JSON.stringify({ results: [{ text: '重试成功' }] })),
  );
  const retryFinal = __ximeMock.asrEvents[__ximeMock.asrEvents.length - 1];
  assert.equal(retryFinal.type, 'final');
  assert.equal(retryFinal.text, '重试成功');

  // 第二轮也失败时触发 emitError 包含 "豆包设备标识已自动更换"
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({ did: '3333333333333', spec: makeDoubaoSpec() }),
  );
  activeHttpHandler = () => ({
    status: 200,
    text: JSON.stringify({ device_id_str: '4444444444444' }),
  });
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=3333333333333',
  );
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=4444444444444',
  );

  await plugin.speech?.start();
  await triggerWsError('first fail');
  await triggerWsError('second fail');
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('豆包设备标识已自动更换'));
});

// 7. 千问引擎：XM 设备标识持久化、attach 握手、前导静音与 newRoundId 结束
test('千问引擎：XM 设备标识持久化、attach 握手、前导静音与 newRoundId 结束', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '千问（云端 API）');

  const expectedUtdid = 'XM' + host.uuid().replace(/-/g, '').toUpperCase().slice(0, 20);
  assert.ok(expectedUtdid.startsWith('XM'));
  assert.equal(expectedUtdid.length, 22);
  const chid = `${host.uuid()}_1`;
  __ximeMock.addWs(plugin._test.createQwenAuthContext(expectedUtdid, chid, '0').url);

  const ok = await plugin.speech?.start();
  const wsOffset = __ximeMock.sentWs.length;
  assert.equal(ok, true);
  assert.equal(host.config.get('qwen_utdid'), expectedUtdid);

  // 握手前喂 1600B 且提前 stop()
  await plugin.speech?.feed(new Uint8Array(1600).fill(7));
  await plugin.speech?.stop();

  await triggerWsOpen();
  const sentAttach = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(sentAttach.length, 1);
  const attachFields = plugin._test.decodeWireMessage(
    (sentAttach[0] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(attachFields, 1), '/voice_assistant/channel/attach');

  // 返回 sessionId -> 注入 6400B 前导静音 + 1600B 音频 = 8000B -> 3 个 3840B 帧(尾帧补零) + complete
  await triggerWsMessage(JSON.stringify({ data: { sessionId: 'sid_1', roundId: 'ro_1' } }));
  const sentAudio = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(sentAudio.length, 5); // attach(1) + send(3) + complete(1)

  const sendFrames: Uint8Array[] = [];
  for (let i = 1; i <= 3; i++) {
    const f = plugin._test.decodeWireMessage(
      (sentAudio[i] as { type: 'binary'; data: Uint8Array }).data,
    );
    assert.equal(plugin._test.firstText(f, 1), '/voice_assistant/channel/asr/send');
    const payloadMsg = plugin._test.decodeWireMessage(plugin._test.firstBytes(f, 6)!);
    const pcmChunk = plugin._test.firstBytes(payloadMsg, 3)!;
    assert.equal(pcmChunk.length, 3840);
    sendFrames.push(pcmChunk);
  }
  const combinedSentPcm = plugin._test.mergeBytes(sendFrames);
  assert.equal(combinedSentPcm.length, 3840 * 3);
  // 前 6400B 全 0，随后 1600B 为 7，剩余尾帧补零
  assert.equal(combinedSentPcm[0], 0);
  assert.equal(combinedSentPcm[6399], 0);
  assert.equal(combinedSentPcm[6400], 7);
  assert.equal(combinedSentPcm[7999], 7);
  assert.equal(combinedSentPcm[8000], 0);

  const lastRoute = plugin._test.decodeWireMessage(
    (sentAudio[4] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(lastRoute, 1), '/voice_assistant/channel/asr/complete');

  // 非递归嵌套 content.text 流式 partial 与 newRoundId 触发 emitFinal
  await triggerWsMessage(
    JSON.stringify({ data: { nested: [{ wrapper: { content: { text: '你好千问' } } }] } }),
  );
  assert.equal(__ximeMock.asrEvents[0].type, 'partial');
  assert.equal(__ximeMock.asrEvents[0].text, '你好千问');

  await triggerWsMessage(
    JSON.stringify({ data: { newRoundId: 'ro_2', content: { text: '你好千问。' } } }),
  );
  const finalEvt = __ximeMock.asrEvents[__ximeMock.asrEvents.length - 1];
  assert.equal(finalEvt.type, 'final');
  assert.equal(finalEvt.text, '你好千问。');
});

// 8. 讯飞引擎：HMAC-SHA256 URL 签名、JSON 帧发送与 wpgs rpl 动态替换
test('讯飞引擎：HMAC-SHA256 URL 签名、JSON 帧发送与 wpgs rpl 动态替换', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '讯飞（云端 API）');

  __ximeMock.addWs(plugin._test.createIflySignedEndpoint(1764775560));

  const ok = await plugin.speech?.start();
  const wsOffset = __ximeMock.sentWs.length;
  assert.equal(ok, true);
  await triggerWsOpen();

  // LEAD 6400B / 1280B = 5 帧
  const afterOpen = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(afterOpen.length, 5);
  const firstFrame = JSON.parse((afterOpen[0] as { type: 'text'; text: string }).text);
  assert.equal(firstFrame.common.app_id, '100IME');
  assert.equal(firstFrame.data.status, 0);
  const secondFrame = JSON.parse((afterOpen[1] as { type: 'text'; text: string }).text);
  assert.equal(secondFrame.data.status, 1);

  await plugin.speech?.feed(new Uint8Array(640).fill(4));
  await plugin.speech?.stop();
  const afterStop = __ximeMock.sentWs.slice(wsOffset);
  assert.equal(afterStop.length, 7);
  const endFrame = JSON.parse((afterStop[6] as { type: 'text'; text: string }).text);
  assert.equal(endFrame.data.status, 2);

  // wpgs 测试：sn=1, sn=2，然后 sn=3 用 rpl 替换 [1, 2]
  await triggerWsMessage(
    JSON.stringify({ code: 0, data: { status: 1, result: { sn: 1, ws: [{ cw: [{ w: '今天' }] }] } } }),
  );
  await triggerWsMessage(
    JSON.stringify({ code: 0, data: { status: 1, result: { sn: 2, ws: [{ cw: [{ w: '天气' }] }] } } }),
  );
  assert.equal(__ximeMock.asrEvents[1].text, '今天天气');

  await triggerWsMessage(
    JSON.stringify({
      code: 0,
      data: {
        status: 2,
        result: { sn: 3, pgs: 'rpl', rg: [1, 2], ws: [{ cw: [{ w: '今天天晴了。' }] }] },
      },
    }),
  );
  const finalEvt = __ximeMock.asrEvents[__ximeMock.asrEvents.length - 1];
  assert.equal(finalEvt.type, 'final');
  assert.equal(finalEvt.text, '今天天晴了。');
});

// 9. 百度引擎：gzip u{ 首包、0x05 纯 PCM 头、并发双 POST 与错误码上报
test('百度引擎：gzip u{ 首包、0x05 纯 PCM 头、并发双 POST 与错误码上报', async () => {
  await resetTestEnv();
  __ximeMock.setConfig('engine', '百度（云端 API）');

  activeHttpHandler = (_req, url) => {
    if (url.includes('/v2/down')) {
      const fIgnore = makeBaiduDownFrame(244, { ignore: true });
      const fOk = makeBaiduDownFrame(240, { err_no: 0, result: { word: ['百度测试成功'] } });
      return { status: 200, body: plugin._test.mergeBytes([fIgnore, fOk]) };
    }
    if (url.includes('/v2/up')) {
      return { status: 200, text: '' };
    }
    return { status: 404, text: '' };
  };

  const ok = await plugin.speech?.start();
  assert.equal(ok, true);
  assert.ok((host.config.get('baidu_cuid') || '').startsWith('00000000000040008000000000000000|'));

  await plugin.speech?.feed(new Uint8Array(1000).fill(6));
  await plugin.speech?.stop();

  assert.equal(__ximeMock.httpRequests.length, 2);
  const downReq = __ximeMock.httpRequests.find((r) => r.url.includes('/v2/down'));
  const upReq = __ximeMock.httpRequests.find((r) => r.url.includes('/v2/up'));
  assert.ok(downReq !== undefined && upReq !== undefined);

  // 校验 upBody 首包魔数 "u{" + [8,0,0,0,0,0,0,3] 以及 0x05 PCM 头
  const upBody = upReq?.body as Uint8Array;
  const pkt0Len = plugin._test.readU32LE(upBody, 0);
  assert.equal(upBody[4], 0);
  assert.equal(upBody[5], 0x75); // 'u'
  assert.equal(upBody[6], 0x7b); // '{'
  assert.equal(upBody[7], 8);
  assert.equal(upBody[14], 3);

  const pkt5Off = 4 + pkt0Len;
  const pkt5Len = plugin._test.readU32LE(upBody, pkt5Off);
  assert.equal(upBody[pkt5Off + 4], 5);
  const pkt1Off = pkt5Off + 4 + pkt5Len;
  assert.equal(upBody[pkt1Off + 4], 1);
  assert.equal(upBody[pkt1Off + 5], 0x05);
  assert.equal(upBody[pkt1Off + 6], 0x00);

  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'final');
  assert.equal(__ximeMock.asrEvents[0].text, '百度测试成功');

  // 错误码 err_no !== 0 上报 emitError
  __ximeMock.asrEvents.length = 0;
  activeHttpHandler = (_req, url) => {
    if (url.includes('/v2/down')) {
      return {
        status: 200,
        body: makeBaiduDownFrame(240, { err_no: -3005, err_msg: 'speech too short' }),
      };
    }
    return { status: 200, text: '' };
  };
  await plugin.speech?.start();
  await plugin.speech?.stop();
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('-3005'));

  // 异常帧长度抛错 '百度响应帧结构无效'
  __ximeMock.asrEvents.length = 0;
  activeHttpHandler = (_req, url) => {
    if (url.includes('/v2/down')) {
      return {
        status: 200,
        body: new Uint8Array([50, 0, 0, 0, 240, 0x7b, 0x7d]),
      };
    }
    return { status: 200, text: '' };
  };
  await plugin.speech?.start();
  await plugin.speech?.stop();
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('百度响应帧结构无效'));
});

// 10. 文字格式与后处理：标点 3 模式、短句去标点、旧配置兼容与豆包智能整理回退
test('文字格式与后处理：标点 3 模式、短句去标点、旧配置兼容与豆包智能整理回退', async () => {
  await resetTestEnv();
  const {
    formatFinalText,
    applyGlossary,
    applyLinePunctuation,
    resolvePunctuationStyle,
    resolveShortSentenceLimit,
  } = plugin._test;

  // 1. 标点 3 模式
  assert.equal(applyLinePunctuation('你好，世界。', '保留所有标点'), '你好，世界。');
  assert.equal(applyLinePunctuation('你好世界。”', '句末不加句号'), '你好世界”');
  assert.equal(applyLinePunctuation('真的吗？', '句末不加句号'), '真的吗？');
  assert.equal(applyLinePunctuation('太棒了！', '句末不加句号'), '太棒了！');
  assert.equal(applyLinePunctuation('真的吗！？', '句末不加标点'), '真的吗');

  // 2. 短句阈值 0 与正整数（多行分别判定）
  assert.equal(applyLinePunctuation('好的。', '保留所有标点', 0), '好的。');
  assert.equal(applyLinePunctuation('好的。', '保留所有标点', 6), '好的');
  assert.equal(applyLinePunctuation('收到！', '保留所有标点', 6), '收到');
  assert.equal(applyLinePunctuation('今天天气非常不错。', '保留所有标点', 6), '今天天气非常不错。');
  assert.equal(applyLinePunctuation('好的。\n今天天气非常不错。', '保留所有标点', 6), '好的\n今天天气非常不错。');

  // 3. 旧配置值兼容映射与阈值解析
  assert.equal(resolvePunctuationStyle('保持原样'), '保留所有标点');
  assert.equal(resolvePunctuationStyle('去句末句号'), '句末不加句号');
  assert.equal(resolvePunctuationStyle('remove_period'), '句末不加句号');
  assert.equal(resolvePunctuationStyle('去句末标点'), '句末不加标点');
  assert.equal(resolvePunctuationStyle('remove_trailing'), '句末不加标点');
  assert.equal(resolvePunctuationStyle('空格代替标点'), '保留所有标点');
  assert.equal(resolvePunctuationStyle('space_replace'), '保留所有标点');
  assert.equal(resolveShortSentenceLimit(''), 0);
  assert.equal(resolveShortSentenceLimit('0'), 0);
  assert.equal(resolveShortSentenceLimit('不启用'), 0);
  assert.equal(resolveShortSentenceLimit('-5'), 0);
  assert.equal(resolveShortSentenceLimit('abc'), 0);
  assert.equal(resolveShortSentenceLimit('8'), 8);
  assert.equal(resolveShortSentenceLimit('999'), 200);

  // 4. 热词替换基础
  const hw = ['# 注释忽略', '智谱 -> GLM\\s4', '去掉词 -> \\0', '换行 => 第一行\\n第二行'].join('\n');
  assert.equal(applyGlossary('我用智，谱测试去掉词和换行', hw), '我用GLM 4测试和第一行\n第二行');

  // 5. 智能文字整理成功 + 句末不加句号
  activeHttpHandler = (_req, url) => {
    assert.ok(url.startsWith('https://ime.oceancloudapi.com/api/v2/ai/text_organization'));
    return {
      status: 200,
      text: JSON.stringify({ code: 0, data: { content: '整理后的文本。' } }),
    };
  };
  const polished = await formatFinalText('嗯那个整理后的文本', {
    smartPolish: true,
    punctuationMode: '句末不加句号',
    shortNoPunct: 0,
    hotwords: '',
  });
  assert.equal(polished, '整理后的文本');

  // 6. E_TIMEOUT 静默回退原文 + 短句去标点
  activeHttpHandler = () => {
    throw new XimeError('E_TIMEOUT', 'timeout 2000ms');
  };
  const fallback = await formatFinalText('收到！', {
    smartPolish: true,
    punctuationMode: '保留所有标点',
    shortNoPunct: 6,
    hotwords: '',
  });
  assert.equal(fallback, '收到');
});

// 11. 并发与取消安全：cancel() 后迟到 WS 与 HTTP 回调不污染新会话
test('并发与取消安全：cancel() 后迟到 WS 与 HTTP 回调不污染新会话', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);

  // 豆包 cancel() 后迟到二进制帧与错误均被忽略
  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({ did: '999888777666', spec: makeDoubaoSpec() }),
  );
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=999888777666',
  );
  await plugin.speech?.start();
  await triggerWsOpen();
  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));
  await plugin.speech?.cancel();

  await triggerWsBinary(
    makeDoubaoResp(
      'TaskResponse',
      20000000,
      '',
      JSON.stringify({ results: [{ index: 0, text: '迟到部分结果', is_interim: true }] }),
    ),
  );
  await triggerWsBinary(
    makeDoubaoResp(
      'SessionFinished',
      20000000,
      '',
      JSON.stringify({ results: [{ index: 0, text: '迟到最终结果' }] }),
    ),
  );
  await triggerWsError('迟到错误');
  assert.equal(__ximeMock.asrEvents.length, 0);

  // 百度 cancel() 后迟到 HTTP 响应不触发 emitFinal，且不污染随后启动的新会话
  __ximeMock.setConfig('engine', '百度（云端 API）');
  let resolveDown: ((v: XimeTestMockResponse) => void) | null = null;
  activeHttpHandler = (_req, url) => {
    if (url.includes('/v2/down')) {
      return new Promise((r) => {
        resolveDown = r;
      });
    }
    return { status: 200, text: '' };
  };
  await plugin.speech?.start();
  const stopPromise = plugin.speech?.stop();
  for (let i = 0; i < 10 && !resolveDown; i++) {
    await Promise.resolve();
  }
  assert.ok(resolveDown !== null);
  await plugin.speech?.cancel();

  // 启动新会话
  activeHttpHandler = (_req, url) => {
    if (url.includes('/v2/down')) {
      return {
        status: 200,
        body: makeBaiduDownFrame(240, { err_no: 0, result: { word: ['新会话结果'] } }),
      };
    }
    return { status: 200, text: '' };
  };
  await plugin.speech?.start();

  // 迟到的旧请求返回
  resolveDown!({
    status: 200,
    body: makeBaiduDownFrame(240, { err_no: 0, result: { word: ['不应该上屏'] } }),
  });
  await stopPromise;
  assert.equal(__ximeMock.asrEvents.length, 0);

  await plugin.speech?.stop();
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'final');
  assert.equal(__ximeMock.asrEvents[0].text, '新会话结果');
});

// 12. 回归：豆包首次匿名设备注册挂起期间提前 stop() 不丢失 stopPending
test('回归：豆包首次匿名设备注册挂起期间提前 stop() 不丢失 stopPending', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);

  let resolveReg: ((v: XimeTestMockResponse) => void) | null = null;
  activeHttpHandler = (_req, url) => {
    if (url.startsWith('https://log-klink.zijieapi.com/service/2/device_register/?')) {
      return new Promise((resolve) => {
        resolveReg = resolve;
      });
    }
    return { status: 404, text: 'unexpected' };
  };

  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=987654321012345',
  );

  // 调用 start() 但不等待返回，注册 HTTP 处于挂起状态
  const startPromise = plugin.speech?.start();
  assert.ok(resolveReg !== null);

  // 注册尚未返回时立即 feed(1600B) 和 stop()
  await plugin.speech?.feed(new Uint8Array(1600).fill(7));
  await plugin.speech?.stop();

  // resolve 注册 HTTP
  resolveReg!({
    status: 200,
    text: JSON.stringify({ device_id_str: '987654321012345' }),
  });
  const started = await startPromise;
  assert.equal(started, true);
  const wsOffset = __ximeMock.sentWs.length;

  await triggerWsOpen();
  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));

  const sent = __ximeMock.sentWs.slice(wsOffset);
  // StartTask, StartSession, TaskRequest(1600B flag=1), TaskRequest(flag=9), FinishSession
  assert.equal(sent.length, 5);
  const audioFrame = plugin._test.decodeWireMessage(
    (sent[2] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(audioFrame, 5), 'TaskRequest');
  assert.equal(plugin._test.firstInt32(audioFrame, 9), 1);
  assert.equal(plugin._test.firstBytes(audioFrame, 7)?.length, 1600);

  const lastFrame = plugin._test.decodeWireMessage(
    (sent[3] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(lastFrame, 5), 'TaskRequest');
  assert.equal(plugin._test.firstInt32(lastFrame, 9), 9);

  const finFrame = plugin._test.decodeWireMessage(
    (sent[4] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(finFrame, 5), 'FinishSession');

  await triggerWsBinary(
    makeDoubaoResp('SessionFinished', 20000000, '', JSON.stringify({ results: [{ text: '早停成功' }] })),
  );
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'final');
  assert.equal(__ximeMock.asrEvents[0].text, '早停成功');
});

// 13. 回归：千问与讯飞在连接未就绪且 WS 状态仍为关闭态前提前 stop() 仍触发收尾
test('回归：千问与讯飞在连接未就绪且 WS 状态仍为关闭态前提前 stop() 仍触发收尾', async () => {
  // 千问：在 connecting 阶段（尚未 onWsOpen / 未收 sessionId）提前 feed() 和 stop()
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '千问（云端 API）');

  const qwenUtdid = 'XM' + host.uuid().replace(/-/g, '').toUpperCase().slice(0, 20);
  const qwenChid = `${host.uuid()}_1`;
  __ximeMock.addWs(plugin._test.createQwenAuthContext(qwenUtdid, qwenChid, '0').url);
  assert.equal(host.ws.getState(), 3);

  const qwenStart = plugin.speech?.start();
  await plugin.speech?.feed(new Uint8Array(1000).fill(5));
  await plugin.speech?.stop();
  assert.equal(await qwenStart, true);

  const qwenOffset = __ximeMock.sentWs.length;
  await triggerWsOpen();
  assert.equal(__ximeMock.sentWs.slice(qwenOffset).length, 1); // attach

  await triggerWsMessage(JSON.stringify({ data: { sessionId: 'sid_early', roundId: 'ro_early' } }));
  const qwenSent = __ximeMock.sentWs.slice(qwenOffset);
  // attach(1) + send(2: 6400+1000=7400 -> 3840 + 3840) + complete(1) = 4
  assert.equal(qwenSent.length, 4);
  const qwenComplete = plugin._test.decodeWireMessage(
    (qwenSent[3] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(qwenComplete, 1), '/voice_assistant/channel/asr/complete');

  await triggerWsMessage(
    JSON.stringify({ data: { newRoundId: 'ro_next', content: { text: '千问早停。' } } }),
  );
  assert.equal(__ximeMock.asrEvents[__ximeMock.asrEvents.length - 1].type, 'final');
  assert.equal(__ximeMock.asrEvents[__ximeMock.asrEvents.length - 1].text, '千问早停。');

  // 讯飞：在 connecting 阶段（尚未 onWsOpen）提前 feed() 和 stop()
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '讯飞（云端 API）');
  __ximeMock.addWs(plugin._test.createIflySignedEndpoint(1764775560));
  assert.equal(host.ws.getState(), 3);

  const iflyStart = plugin.speech?.start();
  await plugin.speech?.feed(new Uint8Array(640).fill(3));
  await plugin.speech?.stop();
  assert.equal(await iflyStart, true);

  const iflyOffset = __ximeMock.sentWs.length;
  await triggerWsOpen();
  const iflySent = __ximeMock.sentWs.slice(iflyOffset);
  // LEAD 6400B / 1280B = 5 + tail 640B = 1 + end(status=2) = 7
  assert.equal(iflySent.length, 7);
  const firstIfly = JSON.parse((iflySent[0] as { type: 'text'; text: string }).text);
  const lastIfly = JSON.parse((iflySent[6] as { type: 'text'; text: string }).text);
  assert.equal(firstIfly.data.status, 0);
  assert.equal(lastIfly.data.status, 2);
});

// 14. 回归：encodeRfc3986 完整边界覆盖
test('回归：encodeRfc3986 完整边界覆盖', async () => {
  await resetTestEnv();
  const { encodeRfc3986 } = plugin._test;

  assert.equal(encodeRfc3986("!'()*"), '%21%27%28%29%2A');
  assert.equal(encodeRfc3986('a b/中文'), 'a%20b%2F%E4%B8%AD%E6%96%87');
  assert.equal(encodeRfc3986('AZaz09-_.~'), 'AZaz09-_.~');
  assert.equal(encodeRfc3986('🎙️😀'), '%F0%9F%8E%99%EF%B8%8F%F0%9F%98%80');

  // 孤立 UTF-16 高/低代理项不抛 URIError 且编码为 U+FFFD (%EF%BF%BD)
  assert.equal(encodeRfc3986('\uD800'), '%EF%BF%BD');
  assert.equal(encodeRfc3986('\uDC00'), '%EF%BF%BD');
  assert.equal(encodeRfc3986('x\uD800y\uDC00!'), 'x%EF%BF%BDy%EF%BF%BD%21');
});

// 15. 回归：applyGlossary 大规则集、最长优先、词间标点吞并与转义覆盖
test('回归：applyGlossary 大规则集、最长优先、词间标点吞并与转义覆盖', async () => {
  await resetTestEnv();
  const { applyGlossary, parseGlossary, expandEscapes } = plugin._test;

  // 转义覆盖校验
  assert.equal(expandEscapes('A\\sB\\tC\\nD\\0E\\\\F\\q\\'), 'A B\tC\nDE\\F\\q\\');

  const rules: string[] = [
    'C -> C_LANG',
    'C++ -> CPP_LANG',
    'foo -> FOO',
    'foo(bar) -> FOOBAR',
    'a.*b -> DOT_STAR_LITERAL',
    '[x] -> BRACKET_X',
    '北京 -> BJ',
    '北京大学 -> PKU',
    '北京大学图书馆 -> PKU_LIB',
    '人工智能 -> AI\\sTECH\\t\\n\\0\\\\\\z',
  ];
  for (let i = rules.length; i < 50; i++) {
    rules.push(`填充词${i} -> REPL_${i}`);
  }
  const glossary = rules.join('\n');
  const parsed = parseGlossary(glossary);
  assert.equal(parsed.length, 50);
  assert.ok(parsed[0].tokens.length >= parsed[parsed.length - 1].tokens.length);

  // 含 emoji 代理对、正则特殊字符、词间混合标点/空白吞并、最长优先
  const input = '🎙️😀我去北， 京——大\t学图书馆看C++和foo(bar)和a.*b和a123b和[x]，也聊人！工…智\n能与填充词10😀';
  const expected =
    '🎙️😀我去PKU_LIB看CPP_LANG和FOOBAR)和DOT_STAR_LITERAL和a123b和BRACKET_X，也聊AI TECH\t\n\\\\z与REPL_10😀';
  assert.equal(applyGlossary(input, glossary), expected);
});

// 16. 回归：WireWriter / decodeWireMessage 边界与异常分支
test('回归：WireWriter / decodeWireMessage 边界与异常分支', async () => {
  await resetTestEnv();
  const { WireWriter, decodeWireMessage, firstInt32, firstUint64, firstText } = plugin._test;

  // 大 uint64 (> 53 位精度) 与负数 int32 补码 (-1, -2147483648)
  const bigVal = 0x123456789abcdef0n;
  const encoded = new WireWriter()
    .writeVarint(1, bigVal)
    .writeVarint(2, -1)
    .writeVarint(3, -2147483648)
    .finish();
  const decoded = decodeWireMessage(encoded);
  assert.equal(firstUint64(decoded, 1), bigVal);
  assert.equal(firstInt32(decoded, 2), -1);
  assert.equal(firstInt32(decoded, 3), -2147483648);

  // wire type 1 (fixed64) 与 5 (fixed32) 跳过解析
  const withFixed = new Uint8Array([
    0x09, 1, 2, 3, 4, 5, 6, 7, 8, // field 1, wireType 1 (fixed64)
    0x15, 9, 10, 11, 12, // field 2, wireType 5 (fixed32)
    0x1a, 2, 0x6f, 0x6b, // field 3, wireType 2 ('ok')
  ]);
  const fixedDecoded = decodeWireMessage(withFixed);
  assert.deepEqual(fixedDecoded.get(1), [{ kind: 'fixed', width: 8 }]);
  assert.deepEqual(fixedDecoded.get(2), [{ kind: 'fixed', width: 4 }]);
  assert.equal(firstText(fixedDecoded, 3), 'ok');

  // 5 种非法输入准确抛错
  assertThrowsWithMessage(
    () => decodeWireMessage(new Uint8Array([0x08, 0x80])),
    'unexpected end of varint',
  );
  assertThrowsWithMessage(
    () =>
      decodeWireMessage(
        new Uint8Array([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x02]),
      ),
    'varint exceeds 64-bit boundary',
  );
  assertThrowsWithMessage(
    () => decodeWireMessage(new Uint8Array([0x09, 1, 2, 3])),
    'fixed-width field exceeds input',
  );
  assertThrowsWithMessage(
    () => decodeWireMessage(new Uint8Array([0x15, 1, 2])),
    'fixed-width field exceeds input',
  );
  assertThrowsWithMessage(
    () => decodeWireMessage(new Uint8Array([0x12, 0x05, 0x61, 0x62])),
    'length-delimited payload exceeds input',
  );
  assertThrowsWithMessage(
    () => decodeWireMessage(new Uint8Array([0x0b])),
    'invalid wire type 3',
  );
});

// 17. 回归：onFinal 后处理抛异常时回退原文并清理 activeSession
test('回归：onFinal 后处理抛异常时回退原文并清理 activeSession', async () => {
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '讯飞（云端 API）');
  __ximeMock.addWs(plugin._test.createIflySignedEndpoint(1764775560));

  plugin._test.setFinalFormatter(async () => {
    throw new Error('formatter boom');
  });

  await plugin.speech?.start();
  await triggerWsOpen();
  await plugin.speech?.feed(new Uint8Array(1280).fill(2));
  await plugin.speech?.stop();

  await triggerWsMessage(
    JSON.stringify({
      code: 0,
      data: {
        status: 2,
        result: { sn: 1, ws: [{ cw: [{ w: '原始识别文本。' }] }] },
      },
    }),
  );

  // 仍以原文调用 emitFinal，不触发 emitError
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'final');
  assert.equal(__ximeMock.asrEvents[0].text, '原始识别文本。');

  // activeSession 已被清理，后续 feed() / stop() 不再作用于已结束会话
  const wsCountAfterFinal = __ximeMock.sentWs.length;
  await plugin.speech?.feed(new Uint8Array(1280).fill(9));
  await plugin.speech?.stop();
  assert.equal(__ximeMock.sentWs.length, wsCountAfterFinal);
  assert.equal(__ximeMock.asrEvents.length, 1);

  // 恢复默认后处理并可正常启动下一轮识别
  plugin._test.setFinalFormatter(null);
  __ximeMock.asrEvents.length = 0;
  __ximeMock.addWs(plugin._test.createIflySignedEndpoint(1764775560));
  const nextOk = await plugin.speech?.start();
  assert.equal(nextOk, true);
  await triggerWsOpen();
  await plugin.speech?.stop();
  await triggerWsMessage(
    JSON.stringify({
      code: 0,
      data: {
        status: 2,
        result: { sn: 1, ws: [{ cw: [{ w: '第二轮成功。' }] }] },
      },
    }),
  );
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'final');
  assert.equal(__ximeMock.asrEvents[0].text, '第二轮成功。');
});

// 18. 回归：流式引擎中途意外断连（onWsClose）上报错误不卡死，且豆包握手阶段意外断连触发单次标识重连
test('回归：流式引擎中途意外断连（onWsClose）上报错误不卡死，且豆包握手阶段意外断连触发单次标识重连', async () => {
  // 1. 豆包：handshaking 阶段意外 onWsClose -> 自动更换 did 并保留预缓冲重连；streaming 阶段再次意外 onWsClose -> emitError 不卡死
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({ did: '1111111111111', spec: makeDoubaoSpec() }),
  );
  activeHttpHandler = () => ({
    status: 200,
    text: JSON.stringify({ device_id_str: '2222222222222' }),
  });
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=1111111111111',
  );
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=2222222222222',
  );

  assert.equal(await plugin.speech?.start(), true);
  await plugin.speech?.feed(new Uint8Array(3200).fill(5));
  await triggerWsOpen(); // 进入 handshaking (StartTask 已发)
  await triggerWsClose(); // 握手阶段意外断连，尚未 stop()
  assert.equal(__ximeMock.asrEvents.length, 0);
  assert.equal(host.config.getJson<{ did: string }>('doubao_device')?.did, '2222222222222');

  const wsOffset = __ximeMock.sentWs.length;
  await triggerWsOpen();
  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));
  const flushed = __ximeMock.sentWs.slice(wsOffset);
  const flushedAudio = plugin._test.decodeWireMessage(
    (flushed[flushed.length - 1] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(flushedAudio, 5), 'TaskRequest');
  assert.equal(plugin._test.firstBytes(flushedAudio, 7)?.length, 3200);

  // streaming 阶段再次意外断连 -> 触发 emitError 且会话不卡死
  await triggerWsClose();
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('连接意外断开'));
  const sentBeforeFeed = __ximeMock.sentWs.length;
  await plugin.speech?.feed(new Uint8Array(3200).fill(6));
  assert.equal(__ximeMock.sentWs.length, sentBeforeFeed);

  // 2. 千问：streaming 阶段意外 onWsClose -> 立即触发 emitError
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '千问（云端 API）');
  const qwenUtdid = 'XM' + host.uuid().replace(/-/g, '').toUpperCase().slice(0, 20);
  const qwenChid = `${host.uuid()}_1`;
  __ximeMock.addWs(plugin._test.createQwenAuthContext(qwenUtdid, qwenChid, '0').url);
  assert.equal(await plugin.speech?.start(), true);
  await triggerWsOpen();
  await triggerWsMessage(JSON.stringify({ data: { sessionId: 'sid_drop', roundId: 'ro_drop' } }));
  await triggerWsClose();
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('千问连接意外断开'));

  // 3. 讯飞：streaming 阶段意外 onWsClose -> 立即触发 emitError
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '讯飞（云端 API）');
  __ximeMock.addWs(plugin._test.createIflySignedEndpoint(1764775560));
  assert.equal(await plugin.speech?.start(), true);
  await triggerWsOpen();
  await triggerWsClose();
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('讯飞连接意外断开'));
});

// 19. 回归：推流阶段 WS 发送异常被内部捕获并触发 emitError（无未处理 rejection）
test('回归：推流阶段 WS 发送异常被内部捕获并触发 emitError（无未处理 rejection）', async () => {
  // 1. 豆包
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({ did: '888777666555', spec: makeDoubaoSpec() }),
  );
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=888777666555',
  );
  assert.equal(await plugin.speech?.start(), true);
  await triggerWsOpen();
  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));
  await host.ws.close();
  await plugin.speech?.feed(new Uint8Array(3840).fill(1));
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('豆包音频帧发送失败'));

  // 2. 千问
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '千问（云端 API）');
  const qwenUtdid = 'XM' + host.uuid().replace(/-/g, '').toUpperCase().slice(0, 20);
  const qwenChid = `${host.uuid()}_1`;
  __ximeMock.addWs(plugin._test.createQwenAuthContext(qwenUtdid, qwenChid, '0').url);
  assert.equal(await plugin.speech?.start(), true);
  await triggerWsOpen();
  await triggerWsMessage(JSON.stringify({ data: { sessionId: 'sid_err', roundId: 'ro_err' } }));
  await host.ws.close();
  await plugin.speech?.feed(new Uint8Array(3840).fill(1));
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('千问音频帧发送失败'));

  // 3. 讯飞
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '讯飞（云端 API）');
  __ximeMock.addWs(plugin._test.createIflySignedEndpoint(1764775560));
  assert.equal(await plugin.speech?.start(), true);
  await triggerWsOpen();
  await host.ws.close();
  await plugin.speech?.feed(new Uint8Array(3840).fill(1));
  assert.equal(__ximeMock.asrEvents.length, 1);
  assert.equal(__ximeMock.asrEvents[0].type, 'error');
  assert.ok((__ximeMock.asrEvents[0].message || '').includes('讯飞音频帧发送失败'));
});

// 20. 回归：英文右引号/括号包裹句末标点裁剪
test('回归：英文右引号/括号包裹句末标点裁剪', async () => {
  await resetTestEnv();
  const { applyLinePunctuation } = plugin._test;

  assert.equal(applyLinePunctuation('"Hello."', '句末不加句号'), '"Hello"');
  assert.equal(applyLinePunctuation('(ok.)', '句末不加句号'), '(ok)');
  assert.equal(applyLinePunctuation('(done!)', '句末不加标点'), '(done)');
  assert.equal(applyLinePunctuation('"Wait?"', '句末不加句号'), '"Wait?"');
});

// 21. 回归：推流重入并发 feed() 与紧随 stop() 不乱序、不丢尾帧
test('回归：推流重入并发 feed() 与紧随 stop() 不乱序、不丢尾帧', async () => {
  // 1. 豆包
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig(
    'doubao_device',
    JSON.stringify({ did: '666555444333', spec: makeDoubaoSpec() }),
  );
  __ximeMock.addWs(
    'wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=666555444333',
  );
  assert.equal(await plugin.speech?.start(), true);
  await triggerWsOpen();
  await triggerWsBinary(makeDoubaoResp('TaskStarted', 20000000));
  await triggerWsBinary(makeDoubaoResp('SessionStarted', 20000000));

  const doubaoOffset = __ximeMock.sentWs.length;
  const d1 = plugin.speech?.feed(new Uint8Array(3200).fill(1));
  const d2 = plugin.speech?.feed(new Uint8Array(3500).fill(2));
  const d3 = plugin.speech?.stop();
  await Promise.all([d1, d2, d3]);

  const doubaoSent = __ximeMock.sentWs.slice(doubaoOffset);
  assert.equal(doubaoSent.length, 5);
  const df0 = plugin._test.decodeWireMessage(
    (doubaoSent[0] as { type: 'binary'; data: Uint8Array }).data,
  );
  const df1 = plugin._test.decodeWireMessage(
    (doubaoSent[1] as { type: 'binary'; data: Uint8Array }).data,
  );
  const df2 = plugin._test.decodeWireMessage(
    (doubaoSent[2] as { type: 'binary'; data: Uint8Array }).data,
  );
  const df3 = plugin._test.decodeWireMessage(
    (doubaoSent[3] as { type: 'binary'; data: Uint8Array }).data,
  );
  const df4 = plugin._test.decodeWireMessage(
    (doubaoSent[4] as { type: 'binary'; data: Uint8Array }).data,
  );
  assert.equal(plugin._test.firstText(df0, 5), 'TaskRequest');
  assert.equal(plugin._test.firstInt32(df0, 9), 1);
  assert.equal(plugin._test.firstBytes(df0, 7)?.length, 3200);
  assert.equal(plugin._test.firstBytes(df0, 7)?.[0], 1);

  assert.equal(plugin._test.firstText(df1, 5), 'TaskRequest');
  assert.equal(plugin._test.firstInt32(df1, 9), 3);
  assert.equal(plugin._test.firstBytes(df1, 7)?.length, 3200);
  assert.equal(plugin._test.firstBytes(df1, 7)?.[0], 2);

  assert.equal(plugin._test.firstText(df2, 5), 'TaskRequest');
  assert.equal(plugin._test.firstInt32(df2, 9), 3);
  assert.equal(plugin._test.firstBytes(df2, 7)?.length, 300);
  assert.equal(plugin._test.firstBytes(df2, 7)?.[0], 2);

  assert.equal(plugin._test.firstText(df3, 5), 'TaskRequest');
  assert.equal(plugin._test.firstInt32(df3, 9), 9);
  assert.equal(plugin._test.firstText(df4, 5), 'FinishSession');

  // 2. 讯飞
  await resetTestEnv();
  __ximeMock.setClock(1764775560);
  __ximeMock.setConfig('engine', '讯飞（云端 API）');
  __ximeMock.addWs(plugin._test.createIflySignedEndpoint(1764775560));
  assert.equal(await plugin.speech?.start(), true);
  await triggerWsOpen();

  const iflyOffset = __ximeMock.sentWs.length;
  const i1 = plugin.speech?.feed(new Uint8Array(2560).fill(1));
  const i2 = plugin.speech?.feed(new Uint8Array(1600).fill(2));
  const i3 = plugin.speech?.stop();
  await Promise.all([i1, i2, i3]);

  const iflySent = __ximeMock.sentWs.slice(iflyOffset);
  assert.equal(iflySent.length, 5);
  const parsedFrames = iflySent.map(
    (m) => JSON.parse((m as { type: 'text'; text: string }).text) as {
      data: { status: number; audio: string };
    },
  );
  assert.equal(parsedFrames[0].data.status, 1);
  assert.equal(parsedFrames[0].data.audio, host.crypto.base64(new Uint8Array(1280).fill(1)));
  assert.equal(parsedFrames[1].data.status, 1);
  assert.equal(parsedFrames[1].data.audio, host.crypto.base64(new Uint8Array(1280).fill(1)));
  assert.equal(parsedFrames[2].data.status, 1);
  assert.equal(parsedFrames[2].data.audio, host.crypto.base64(new Uint8Array(1280).fill(2)));
  assert.equal(parsedFrames[3].data.status, 1);
  assert.equal(parsedFrames[3].data.audio, host.crypto.base64(new Uint8Array(320).fill(2)));
  assert.equal(parsedFrames[4].data.status, 2);
  assert.equal(parsedFrames[4].data.audio, '');
});
