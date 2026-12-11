function escapeHTML(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatMessageHTML(msg) {
  var badge = '[Nex]';
  switch (msg.kind) {
    case 'task_completed':
      badge = '✅ [Nex]';
      break;
    case 'approval':
      badge = '🔐 [Nex Approval]';
      break;
    case 'question':
      badge = '❓ [Nex Input Needed]';
      break;
    case 'plan_approval':
      badge = '📋 [Nex Plan Review]';
      break;
    case 'test':
      badge = '🔔 [Nex Test]';
      break;
  }
  var title = String(msg.title || 'Notification').trim();
  var text = '<b>' + escapeHTML(badge + ' ' + title) + '</b>';

  if (msg.session_title) {
    var meta = String(msg.session_title).trim();
    if (msg.runner_name) {
      meta += ' · ' + String(msg.runner_name).trim();
    }
    text += '\n<i>' + escapeHTML(meta) + '</i>';
  }

  if (msg.body) {
    var body = String(msg.body).trim();
    if (body.length > 3200) {
      body = body.slice(0, 3200) + '...';
    }
    if (body) {
      text += '\n\n' + escapeHTML(body);
    }
  }
  return text;
}

function sendTelegram(msg) {
  var cfg = nex.config || {};
  var token = String(nex.secrets.get('bot_token') || '').trim();
  if (!token) {
    throw new Error('nex-plugin-telegram-notify: bot_token secret is required');
  }
  var chatId = String(cfg.chat_id || '').trim();
  if (!chatId) {
    throw new Error('nex-plugin-telegram-notify: chat_id is required');
  }
  var apiBase = String(cfg.api_base_url || 'https://api.telegram.org').trim().replace(/\/+$/, '');
  if (!apiBase) {
    apiBase = 'https://api.telegram.org';
  }

  var payload = {
    chat_id: chatId,
    text: formatMessageHTML(msg),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };

  if (cfg.message_thread_id) {
    var tid = parseInt(String(cfg.message_thread_id).trim(), 10);
    if (!isNaN(tid) && tid > 0) {
      payload.message_thread_id = tid;
    }
  }

  var resp = nex.http.fetch({
    method: 'POST',
    url: apiBase + '/bot' + token + '/sendMessage',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  var parsed = {};
  try {
    if (resp.body) parsed = JSON.parse(resp.body);
  } catch (e) {
    // ignore non-json
  }

  if (resp.status >= 400 || (resp.body && parsed.ok === false)) {
    var desc = parsed.description || resp.body || ('HTTP ' + resp.status);
    throw new Error('Telegram API error (' + resp.status + '): ' + desc);
  }
  return { ok: true, status: resp.status };
}

exports.onNotify = function (msg) {
  var cfg = nex.config || {};
  var events = Array.isArray(cfg.events) ? cfg.events : [];
  if (msg.kind !== 'test' && events.length > 0 && events.indexOf(msg.kind) === -1) {
    return { skipped: true, reason: 'event_filtered' };
  }
  return sendTelegram(msg);
};

exports.onAction = function (action) {
  if (action === 'test') {
    return sendTelegram({
      kind: 'test',
      title: 'Telegram channel connected',
      body: 'Nex App Plugin notifications will be delivered to this chat.',
    });
  }
  throw new Error('nex-plugin-telegram-notify: unknown action ' + action);
};
