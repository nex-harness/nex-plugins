function getToken() {
  var tok = String(nex.secrets.get('bot_token') || '').trim();
  if (!tok) {
    throw new Error('nex-channel-telegram: bot_token secret is required');
  }
  return tok;
}

function getApiBase() {
  var cfg = nex.config || {};
  var base = String(cfg.api_base_url || 'https://api.telegram.org').trim().replace(/\/+$/, '');
  return base || 'https://api.telegram.org';
}

function callTelegram(method, payload, timeoutMs) {
  var token = getToken();
  var req = {
    method: 'POST',
    url: getApiBase() + '/bot' + token + '/' + method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  };
  if (timeoutMs) {
    req.timeout_ms = timeoutMs;
  }
  var resp = nex.http.fetch(req);
  var parsed = {};
  try {
    if (resp.body) parsed = JSON.parse(resp.body);
  } catch (e) {
    // ignore non-json
  }
  return { status: resp.status, ok: resp.ok && parsed.ok === true, data: parsed, raw: resp.body };
}

function buildReplyMarkup(selection, clearSelection) {
  if (clearSelection) {
    return { inline_keyboard: [] };
  }
  if (!selection || !Array.isArray(selection.options) || selection.options.length === 0) {
    return undefined;
  }
  var rows = [];
  for (var i = 0; i < selection.options.length; i++) {
    var opt = selection.options[i];
    rows.push([
      {
        text: String(opt.label || opt.id || ''),
        callback_data: String(opt.callback_data || ''),
      },
    ]);
  }
  if (selection.show_cancel) {
    rows.push([
      {
        text: String(selection.cancel_label || 'Cancel'),
        callback_data: String(selection.cancel_callback_data || ''),
      },
    ]);
  }
  return { inline_keyboard: rows };
}

function parseAttachments(message) {
  var out = [];
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    var p = message.photo[message.photo.length - 1];
    if (p && p.file_id) {
      out.push({
        id: p.file_id,
        kind: 'image',
        filename: 'telegram-photo.jpg',
        mime_type: 'image/jpeg',
        size_bytes: p.file_size || 0,
        file_id: p.file_id,
      });
    }
  }
  if (message.voice && message.voice.file_id) {
    out.push({
      id: message.voice.file_id,
      kind: 'audio',
      filename: 'telegram-voice.ogg',
      mime_type: message.voice.mime_type || 'audio/ogg',
      size_bytes: message.voice.file_size || 0,
      file_id: message.voice.file_id,
    });
  }
  if (message.audio && message.audio.file_id) {
    out.push({
      id: message.audio.file_id,
      kind: 'audio',
      filename: message.audio.file_name || 'telegram-audio.mp3',
      mime_type: message.audio.mime_type || 'audio/mpeg',
      size_bytes: message.audio.file_size || 0,
      file_id: message.audio.file_id,
    });
  }
  if (message.video && message.video.file_id) {
    out.push({
      id: message.video.file_id,
      kind: 'video',
      filename: message.video.file_name || 'telegram-video.mp4',
      mime_type: message.video.mime_type || 'video/mp4',
      size_bytes: message.video.file_size || 0,
      file_id: message.video.file_id,
    });
  }
  if (message.document && message.document.file_id) {
    var docMime = message.document.mime_type || 'application/octet-stream';
    var kind = docMime.indexOf('image/') === 0 ? 'image' : 'file';
    out.push({
      id: message.document.file_id,
      kind: kind,
      filename: message.document.file_name || 'telegram-document',
      mime_type: docMime,
      size_bytes: message.document.file_size || 0,
      file_id: message.document.file_id,
    });
  }
  return out;
}

function parseTelegramUpdate(update, botUsername) {
  if (!update || typeof update !== 'object') return null;
  var updateId = update.update_id !== undefined ? String(update.update_id) : '';

  if (update.message) {
    var msg = update.message;
    var chat = msg.chat || {};
    var from = msg.from || {};
    if (from.is_bot) return null;

    var text = typeof msg.text === 'string' ? msg.text : (typeof msg.caption === 'string' ? msg.caption : '');
    var atts = parseAttachments(msg);
    if (!text && atts.length === 0) return null;

    var chatType = chat.type === 'private' ? 'private' : (msg.message_thread_id ? 'thread' : 'group');
    var mentioned = false;
    if (botUsername && text) {
      var mentionTag = '@' + botUsername.toLowerCase();
      if (text.toLowerCase().indexOf(mentionTag) !== -1) {
        mentioned = true;
      }
    }
    if (msg.reply_to_message && msg.reply_to_message.from && msg.reply_to_message.from.is_bot) {
      if (!botUsername || String(msg.reply_to_message.from.username || '').toLowerCase() === botUsername.toLowerCase()) {
        mentioned = true;
      }
    }

    return {
      event_id: updateId ? 'tg_u_' + updateId : ('tg_m_' + String(msg.message_id || '')),
      kind: 'message',
      chat_type: chatType,
      chat_id: String(chat.id || ''),
      thread_id: msg.message_thread_id ? String(msg.message_thread_id) : '',
      user_id: String(from.id || ''),
      display_name: from.username || from.first_name || '',
      message_id: msg.message_id !== undefined ? String(msg.message_id) : '',
      text: text,
      mentioned_bot: mentioned,
      attachments: atts,
    };
  }

  if (update.callback_query) {
    var cq = update.callback_query;
    var cqMsg = cq.message || {};
    var cqChat = cqMsg.chat || {};
    var cqFrom = cq.from || {};
    var data = String(cq.data || '');
    if (!data) return null;
    var cqChatType = cqChat.type === 'private' ? 'private' : (cqMsg.message_thread_id ? 'thread' : 'group');
    return {
      event_id: updateId ? 'tg_u_' + updateId : ('tg_cb_' + String(cq.id || '')),
      kind: 'callback',
      chat_type: cqChatType,
      chat_id: String(cqChat.id || cqFrom.id || ''),
      thread_id: cqMsg.message_thread_id ? String(cqMsg.message_thread_id) : '',
      user_id: String(cqFrom.id || ''),
      display_name: cqFrom.username || cqFrom.first_name || '',
      message_id: cqMsg.message_id !== undefined ? String(cqMsg.message_id) : '',
      interaction_id: String(cq.id || ''),
      callback_data: data,
    };
  }
  return null;
}

exports.probe = function () {
  var res = callTelegram('getMe', {});
  if (!res.ok) {
    return { ok: false, message: (res.data && res.data.description) || ('HTTP ' + res.status) };
  }
  var me = (res.data && res.data.result) || {};
  if (me.username) {
    nex.kv.set('bot_username', String(me.username));
  }
  return {
    ok: true,
    bot_id: me.id !== undefined ? String(me.id) : '',
    bot_name: me.first_name || me.username || 'Telegram Bot',
    username: me.username || '',
    message: 'Telegram bot is reachable.',
  };
};

exports.preparePoll = function () {
  try {
    callTelegram('deleteWebhook', { drop_pending_updates: false });
    var me = callTelegram('getMe', {});
    if (me.ok && me.data && me.data.result && me.data.result.username) {
      nex.kv.set('bot_username', String(me.data.result.username));
    }
  } catch (e) {
    // non-fatal
  }
  return { ok: true };
};

exports.syncCommands = function (commands) {
  if (!Array.isArray(commands)) return { ok: true };
  var mapped = [];
  for (var i = 0; i < commands.length; i++) {
    mapped.push({
      command: String(commands[i].name || '').toLowerCase(),
      description: String(commands[i].description || commands[i].name || ''),
    });
  }
  callTelegram('setMyCommands', { commands: mapped });
  return { ok: true };
};

exports.buildPollRequest = function (cursor) {
  var token = getToken();
  var body = {
    timeout: 25,
    allowed_updates: ['message', 'callback_query'],
  };
  if (cursor !== null && cursor !== undefined && Number(cursor) > 0) {
    body.offset = Number(cursor);
  }
  return {
    method: 'POST',
    url: getApiBase() + '/bot' + token + '/getUpdates',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    timeout_ms: 40000,
  };
};

exports.parsePollResponse = function (resp, cursor) {
  if (!resp) return { error: 'empty poll response' };
  if (resp.status === 409) {
    return {
      error: 'Telegram token is already used by another polling client (409 Conflict).',
      retry_after_ms: 10000,
    };
  }
  var parsed = {};
  try {
    if (resp.body) parsed = JSON.parse(resp.body);
  } catch (e) {
    return { error: 'invalid JSON from Telegram getUpdates (HTTP ' + resp.status + ')' };
  }
  if (!resp.ok || parsed.ok !== true || !Array.isArray(parsed.result)) {
    return {
      error: parsed.description || ('Telegram getUpdates failed: HTTP ' + resp.status),
      retry_after_ms: 5000,
    };
  }
  var botUsername = String(nex.kv.get('bot_username') || '');
  var events = [];
  var maxId = cursor ? Number(cursor) - 1 : -1;
  for (var i = 0; i < parsed.result.length; i++) {
    var u = parsed.result[i];
    if (u && typeof u.update_id === 'number' && u.update_id > maxId) {
      maxId = u.update_id;
    }
    var ev = parseTelegramUpdate(u, botUsername);
    if (ev) events.push(ev);
  }
  var out = { events: events };
  if (maxId >= 0) {
    out.next_cursor = maxId + 1;
  }
  return out;
};

exports.onWebhook = function (req) {
  var expected = String(nex.secrets.get('webhook_secret') || '').trim();
  if (expected) {
    var got = String((req.headers && req.headers['x-telegram-bot-api-secret-token']) || '');
    if (got !== expected) {
      return { status: 401, body: JSON.stringify({ error: 'invalid telegram webhook secret' }) };
    }
  }
  var update = {};
  try {
    update = JSON.parse(req.body || '{}');
  } catch (e) {
    return { status: 400, body: JSON.stringify({ error: 'invalid json' }) };
  }
  var botUsername = String(nex.kv.get('bot_username') || '');
  var ev = parseTelegramUpdate(update, botUsername);
  return {
    status: 200,
    body: JSON.stringify({ ok: true }),
    events: ev ? [ev] : [],
  };
};

exports.send = function (msg) {
  var markup = buildReplyMarkup(msg.selection, msg.clear_selection);
  var basePayload = {
    chat_id: msg.chat_id,
    text: String(msg.text || ''),
    disable_web_page_preview: true,
  };
  if (msg.thread_id) {
    var tid = parseInt(String(msg.thread_id), 10);
    if (!isNaN(tid) && tid > 0) {
      basePayload.message_thread_id = tid;
    }
  }
  if (markup) {
    basePayload.reply_markup = markup;
  }

  var mdPayload = Object.assign({}, basePayload);
  if (msg.format !== 'plain') {
    mdPayload.parse_mode = 'Markdown';
  }
  var res = callTelegram('sendMessage', mdPayload);
  // Fallback to plain text ONLY on explicit Markdown entity parse rejection (400).
  if (!res.ok && res.status === 400 && (!res.data.description || /parse|entities|markdown/i.test(res.data.description))) {
    res = callTelegram('sendMessage', basePayload);
  }
  if (!res.ok) {
    throw new Error('Telegram sendMessage failed: ' + ((res.data && res.data.description) || ('HTTP ' + res.status)));
  }
  var mid = res.data && res.data.result && res.data.result.message_id !== undefined
    ? String(res.data.result.message_id)
    : '';
  return { message_id: mid };
};

exports.edit = function (messageId, msg) {
  var mid = parseInt(String(messageId), 10);
  if (isNaN(mid)) return { ok: false };
  var markup = buildReplyMarkup(msg.selection, msg.clear_selection);
  var basePayload = {
    chat_id: msg.chat_id,
    message_id: mid,
    text: String(msg.text || ''),
    disable_web_page_preview: true,
  };
  if (markup) {
    basePayload.reply_markup = markup;
  }
  var mdPayload = Object.assign({}, basePayload);
  if (msg.format !== 'plain') {
    mdPayload.parse_mode = 'Markdown';
  }
  var res = callTelegram('editMessageText', mdPayload);
  if (!res.ok && res.status === 400 && (!res.data.description || /parse|entities|markdown/i.test(res.data.description))) {
    res = callTelegram('editMessageText', basePayload);
  }
  return { ok: res.ok };
};

exports.ackInteraction = function (interactionId, toast) {
  if (!interactionId) return { ok: true };
  var payload = { callback_query_id: String(interactionId) };
  if (toast) {
    payload.text = String(toast).slice(0, 180);
  }
  callTelegram('answerCallbackQuery', payload, 2500);
  return { ok: true };
};

exports.sendTyping = function (target) {
  if (!target || !target.chat_id) return { ok: true };
  var payload = { chat_id: target.chat_id, action: 'typing' };
  if (target.thread_id) {
    var tid = parseInt(String(target.thread_id), 10);
    if (!isNaN(tid) && tid > 0) payload.message_thread_id = tid;
  }
  callTelegram('sendChatAction', payload, 4000);
  return { ok: true };
};

exports.downloadAttachment = function (att) {
  if (!att || !att.file_id) return null;
  var res = callTelegram('getFile', { file_id: att.file_id }, 15000);
  if (!res.ok || !res.data || !res.data.result || !res.data.result.file_path) {
    throw new Error('Telegram getFile failed');
  }
  var filePath = res.data.result.file_path;
  var url = getApiBase() + '/file/bot' + getToken() + '/' + filePath;
  return nex.media.downloadToTemp(
    { method: 'GET', url: url, timeout_ms: 30000 },
    { filename: att.filename || '', mime_type: att.mime_type || '' }
  );
};
