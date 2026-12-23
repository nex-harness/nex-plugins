// Discord Gateway v10 Intents: GUILDS (1<<0) | GUILD_MESSAGES (1<<9) | DIRECT_MESSAGES (1<<12) | MESSAGE_CONTENT (1<<15)
var DISCORD_INTENTS = 1 | (1 << 9) | (1 << 12) | (1 << 15);

function getToken() {
  var tok = String(nex.secrets.get('bot_token') || '').trim();
  if (!tok) {
    throw new Error('nex-channel-discord: bot_token secret is required');
  }
  return tok;
}

function getApiBase() {
  var cfg = nex.config || {};
  var base = String(cfg.api_base_url || 'https://discord.com/api/v10').trim().replace(/\/+$/, '');
  return base || 'https://discord.com/api/v10';
}

function discordFetch(method, path, payload, timeoutMs) {
  var req = {
    method: method,
    url: getApiBase() + path,
    headers: {
      Authorization: 'Bot ' + getToken(),
      'Content-Type': 'application/json',
      'User-Agent': 'NexChannelDiscord (https://github.com/nex-harness/Nex, 0.1.0)',
    },
  };
  if (payload !== undefined && payload !== null) {
    req.body = JSON.stringify(payload);
  }
  if (timeoutMs) {
    req.timeout_ms = timeoutMs;
  }
  var resp = nex.http.fetch(req);
  var parsed = {};
  try {
    if (resp.body) parsed = JSON.parse(resp.body);
  } catch (e) {
    // ignore
  }
  return { status: resp.status, ok: resp.ok, data: parsed, raw: resp.body };
}

function buildDiscordComponents(selection, clearSelection) {
  if (clearSelection) {
    return [];
  }
  if (!selection || !Array.isArray(selection.options) || selection.options.length === 0) {
    return undefined;
  }
  var buttons = [];
  for (var i = 0; i < selection.options.length && buttons.length < 24; i++) {
    var opt = selection.options[i];
    buttons.push({
      type: 2, // BUTTON
      style: 2, // SECONDARY
      label: String(opt.label || opt.id || '').slice(0, 80),
      custom_id: String(opt.callback_data || '').slice(0, 100),
    });
  }
  if (selection.show_cancel && buttons.length < 25) {
    buttons.push({
      type: 2,
      style: 4, // DANGER
      label: String(selection.cancel_label || 'Cancel').slice(0, 80),
      custom_id: String(selection.cancel_callback_data || '').slice(0, 100),
    });
  }
  var rows = [];
  for (var r = 0; r < buttons.length; r += 5) {
    rows.push({
      type: 1, // ACTION_ROW
      components: buttons.slice(r, r + 5),
    });
  }
  return rows;
}

function parseDiscordAttachments(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var a = list[i];
    if (!a || !a.url) continue;
    var ct = String(a.content_type || 'application/octet-stream').toLowerCase();
    var kind = 'file';
    if (ct.indexOf('image/') === 0) kind = 'image';
    else if (ct.indexOf('audio/') === 0) kind = 'audio';
    else if (ct.indexOf('video/') === 0) kind = 'video';
    out.push({
      id: String(a.id || ('att_' + i)),
      kind: kind,
      filename: String(a.filename || 'attachment'),
      mime_type: ct,
      size_bytes: a.size || 0,
      url: String(a.url),
    });
  }
  return out;
}

exports.probe = function () {
  var res = discordFetch('GET', '/users/@me');
  if (!res.ok) {
    return { ok: false, message: (res.data && res.data.message) || ('HTTP ' + res.status) };
  }
  if (res.data && res.data.id) {
    nex.kv.set('bot_id', String(res.data.id));
  }
  return {
    ok: true,
    bot_id: String(res.data.id || ''),
    bot_name: res.data.global_name || res.data.username || 'Discord Bot',
    username: res.data.username || '',
    message: 'Discord bot is reachable.',
  };
};

exports.getWSConfig = function (state) {
  var st = state || {};
  var base = st.resume_gateway_url;
  if (!base) {
    var res = discordFetch('GET', '/gateway/bot');
    if (!res.ok || !res.data || !res.data.url) {
      throw new Error('Discord gateway/bot discovery failed: HTTP ' + res.status);
    }
    base = String(res.data.url);
  }
  base = base.replace(/\/+$/, '');
  var url = base;
  if (base.indexOf('?') === -1) {
    var schemeIdx = base.indexOf('://');
    var hasPath = schemeIdx !== -1 && base.indexOf('/', schemeIdx + 3) !== -1;
    url = base + (hasPath ? '?v=10&encoding=json' : '/?v=10&encoding=json');
  }
  return { url: url };
};

exports.onWSHeartbeat = function (state) {
  var seq = state && state.seq !== undefined ? state.seq : null;
  return {
    send_frames: [JSON.stringify({ op: 1, d: seq })],
  };
};

exports.onWSMessage = function (frame, state) {
  var payload = {};
  try {
    payload = JSON.parse(frame || '{}');
  } catch (e) {
    return {};
  }
  var st = state || {};
  var out = { events: [], send_frames: [], state_patch: {} };

  if (payload.s !== null && payload.s !== undefined) {
    out.state_patch.seq = payload.s;
  }

  // OP 10: HELLO -> configure heartbeat & send IDENTIFY or RESUME
  if (payload.op === 10 && payload.d) {
    if (payload.d.heartbeat_interval) {
      out.heartbeat_interval_ms = Number(payload.d.heartbeat_interval);
    }
    if (st.session_id && st.seq !== undefined && st.seq !== null) {
      out.send_frames.push(JSON.stringify({
        op: 6,
        d: {
          token: getToken(),
          session_id: st.session_id,
          seq: st.seq,
        },
      }));
    } else {
      out.send_frames.push(JSON.stringify({
        op: 2,
        d: {
          token: getToken(),
          intents: DISCORD_INTENTS,
          properties: {
            os: 'linux',
            browser: 'nex',
            device: 'nex',
          },
        },
      }));
    }
    return out;
  }

  // OP 1: Immediate Heartbeat request
  if (payload.op === 1) {
    out.send_frames.push(JSON.stringify({ op: 1, d: out.state_patch.seq !== undefined ? out.state_patch.seq : (st.seq || null) }));
    return out;
  }

  // OP 7: Reconnect requested by Discord
  if (payload.op === 7) {
    out.reconnect = true;
    return out;
  }

  // OP 9: Invalid session -> clear resume state and reconnect fresh
  if (payload.op === 9) {
    out.state_patch.session_id = null;
    out.state_patch.resume_gateway_url = null;
    out.state_patch.seq = null;
    out.reconnect = true;
    return out;
  }

  // OP 0: DISPATCH events
  if (payload.op === 0) {
    var t = payload.t;
    var d = payload.d || {};

    if (t === 'READY') {
      if (d.session_id) out.state_patch.session_id = d.session_id;
      if (d.resume_gateway_url) out.state_patch.resume_gateway_url = d.resume_gateway_url;
      if (d.user && d.user.id) {
        nex.kv.set('bot_id', String(d.user.id));
        out.state_patch.bot_id = String(d.user.id);
      }
      return out;
    }

    if (t === 'MESSAGE_CREATE') {
      var author = d.author || {};
      if (author.bot) return out;
      var botId = String(st.bot_id || nex.kv.get('bot_id') || '');
      var mentioned = false;
      if (botId && Array.isArray(d.mentions)) {
        for (var i = 0; i < d.mentions.length; i++) {
          if (d.mentions[i] && String(d.mentions[i].id) === botId) {
            mentioned = true;
            break;
          }
        }
      }
      var content = String(d.content || '');
      if (botId && mentioned) {
        content = content.replace(new RegExp('<@!?' + botId + '>', 'g'), '').trim();
      }
      var atts = parseDiscordAttachments(d.attachments);
      if (!content && atts.length === 0) return out;

      var isDM = !d.guild_id;
      var chatType = isDM ? 'private' : (d.thread ? 'thread' : 'group');
      out.events.push({
        event_id: 'dc_m_' + String(d.id || ''),
        kind: 'message',
        chat_type: chatType,
        chat_id: String(d.channel_id || ''),
        thread_id: !isDM ? String(d.channel_id || '') : '',
        user_id: String(author.id || ''),
        display_name: author.global_name || author.username || '',
        message_id: String(d.id || ''),
        text: content,
        mentioned_bot: mentioned,
        attachments: atts,
      });
      return out;
    }

    if (t === 'INTERACTION_CREATE' && d.type === 3 && d.data && d.data.custom_id) {
      var user = (d.member && d.member.user) || d.user || {};
      var isDMInt = !d.guild_id;
      out.events.push({
        event_id: 'dc_i_' + String(d.id || ''),
        kind: 'callback',
        chat_type: isDMInt ? 'private' : 'group',
        chat_id: String(d.channel_id || ''),
        thread_id: !isDMInt ? String(d.channel_id || '') : '',
        user_id: String(user.id || ''),
        display_name: user.global_name || user.username || '',
        message_id: d.message ? String(d.message.id || '') : '',
        interaction_id: String(d.id || '') + ':' + String(d.token || ''),
        callback_data: String(d.data.custom_id),
      });
      return out;
    }
  }

  return out;
};

exports.send = function (msg) {
  var payload = {
    content: String(msg.text || '').slice(0, 2000),
  };
  var comps = buildDiscordComponents(msg.selection, msg.clear_selection);
  if (comps !== undefined) {
    payload.components = comps;
  }
  var res = discordFetch('POST', '/channels/' + encodeURIComponent(msg.chat_id) + '/messages', payload);
  if (!res.ok) {
    throw new Error('Discord send failed (' + res.status + '): ' + ((res.data && res.data.message) || res.raw));
  }
  return { message_id: res.data && res.data.id ? String(res.data.id) : '' };
};

exports.edit = function (messageId, msg) {
  var payload = {
    content: String(msg.text || '').slice(0, 2000),
  };
  var comps = buildDiscordComponents(msg.selection, msg.clear_selection);
  if (comps !== undefined) {
    payload.components = comps;
  }
  var res = discordFetch(
    'PATCH',
    '/channels/' + encodeURIComponent(msg.chat_id) + '/messages/' + encodeURIComponent(messageId),
    payload
  );
  return { ok: res.ok };
};

exports.ackInteraction = function (interactionId) {
  if (!interactionId || String(interactionId).indexOf(':') === -1) return { ok: true };
  var parts = String(interactionId).split(':');
  var id = parts[0];
  var token = parts.slice(1).join(':');
  // Type 6: DEFERRED_UPDATE_MESSAGE — acknowledges button click immediately without creating a duplicate message.
  discordFetch('POST', '/interactions/' + encodeURIComponent(id) + '/' + encodeURIComponent(token) + '/callback', {
    type: 6,
  }, 2500);
  return { ok: true };
};

exports.sendTyping = function (target) {
  if (!target || !target.chat_id) return { ok: true };
  discordFetch('POST', '/channels/' + encodeURIComponent(target.chat_id) + '/typing', {}, 4000);
  return { ok: true };
};

exports.downloadAttachment = function (att) {
  if (!att || !att.url) return null;
  return nex.media.downloadToTemp(
    { method: 'GET', url: String(att.url), timeout_ms: 30000 },
    { filename: att.filename || '', mime_type: att.mime_type || '' }
  );
};
