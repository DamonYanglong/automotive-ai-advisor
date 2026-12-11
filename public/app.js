const getElement = (id) => document.getElementById(id);

const elements = {
  scenarios: getElement('scenarios'),
  start: getElement('start-session'),
  chat: getElement('chat-heading').closest('.chat-panel'),
  activeScenario: getElement('active-scenario'),
  transcript: getElement('transcript'),
  optOut: getElement('opt-out'),
  optOutStatus: getElement('opt-out-status'),
  handoff: getElement('handoff'),
  handoffHeading: getElement('handoff-heading'),
  handoffCopy: getElement('handoff-copy'),
  handoffActions: getElement('handoff-actions'),
  decline: getElement('decline'),
  accept: getElement('accept'),
  form: getElement('message-form'),
  message: getElement('message'),
  send: getElement('send-message'),
  error: getElement('error-banner'),
  errorText: getElement('error-text'),
  retry: getElement('retry-load'),
};

const handoffCopy = {
  offered: ['Simulated human handoff', 'Choose whether to continue with a human advisor in this demo.'],
  accepted: ['Handoff accepted', 'This was a simulation. No advisor was contacted and no appointment was booked.'],
  declined: ['Handoff declined', 'You can continue asking questions in this conversation.'],
};

let scenarios = [];
let selectedScenario = null;
let session = null;
let busy = false;
let renderedSession = null;
let renderedMessages = [];

async function request(path, { method = 'GET', body, missingSession = false } = {}) {
  const options = { method, cache: 'no-store', headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  const response = await fetch(path, options);
  if (missingSession && response.status === 404) return null;

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const serverError = typeof data?.error === 'string' ? data.error : data?.error?.message;
    const message = serverError || data?.message || `Request failed (${response.status}). Please try again.`;
    throw new Error(message);
  }
  if (data === null) throw new Error('The server returned an empty or invalid response. Please try again.');
  return data;
}

function makeText(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function showError(message, canRetry = false) {
  elements.errorText.textContent = message || '';
  elements.error.hidden = !message;
  elements.retry.hidden = !canRetry;
}

function renderScenarios() {
  const choices = scenarios.map((scenario) => {
    const button = makeText('button', '', 'scenario-option');
    button.type = 'button';
    button.dataset.scenarioId = scenario.id;
    button.append(
      makeText('span', scenario.title, 'scenario-title'),
      makeText('span', scenario.summary, 'scenario-summary'),
    );
    return button;
  });
  if (choices.length === 0) choices.push(makeText('p', 'No scenarios are available.', 'muted'));
  elements.scenarios.replaceChildren(...choices);
}

function renderControls() {
  for (const button of elements.scenarios.querySelectorAll('button')) {
    button.disabled = busy;
    button.setAttribute('aria-pressed', String(button.dataset.scenarioId === selectedScenario));
  }

  elements.start.disabled = busy || !selectedScenario;
  elements.start.textContent = session ? 'Start new conversation' : 'Start conversation';
  elements.retry.disabled = busy;
  elements.chat.setAttribute('aria-busy', String(busy));
  elements.message.disabled = busy || !session;
  elements.send.disabled = busy || !session || !elements.message.value.trim();
  elements.optOut.hidden = !session || Boolean(session.optedOut);
  elements.optOut.disabled = busy;
  elements.optOutStatus.hidden = !session?.optedOut;
  elements.decline.disabled = busy;
  elements.accept.disabled = busy;
}

function makeMessage(message) {
  const isUser = message.role === 'user';
  const article = document.createElement('article');
  article.className = `message ${isUser ? 'user' : 'assistant'}`;
  article.append(
    makeText('p', isUser ? 'You' : 'Advisor', 'message-role'),
    makeText('p', message.text, 'message-text'),
  );

  const citations = message.citations || [];
  if (citations.length) {
    const details = document.createElement('details');
    details.className = 'citations';
    details.append(makeText('summary', `Sources (${citations.length})`));

    const list = document.createElement('ul');
    for (const citation of citations) {
      const item = document.createElement('li');
      item.append(makeText('strong', citation.label), makeText('p', citation.detail, 'citation-detail'));
      list.append(item);
    }
    details.append(list);
    article.append(details);
  }
  return article;
}

function renderTranscript() {
  const sessionId = session?.id || null;
  const messages = session?.messages || [];
  const messageKeys = messages.map((message) => JSON.stringify(message));
  const samePrefix = renderedSession === sessionId && renderedMessages.length <= messageKeys.length
    && renderedMessages.every((message, index) => message === messageKeys[index]);
  if (samePrefix && renderedMessages.length === messageKeys.length) return;

  if (!samePrefix || renderedMessages.length === 0) elements.transcript.replaceChildren();
  if (messages.length === 0) {
    const placeholder = session
      ? 'Ask a question to get started.'
      : 'Choose a scenario to start a conversation.';
    elements.transcript.append(makeText('p', placeholder, 'empty-state'));
  } else {
    const startIndex = samePrefix ? renderedMessages.length : 0;
    elements.transcript.append(...messages.slice(startIndex).map(makeMessage));
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
  }
  renderedSession = sessionId;
  renderedMessages = messageKeys;
}

function renderSession() {
  const scenario = scenarios.find(({ id }) => id === session?.scenarioId);
  elements.activeScenario.textContent = scenario?.title || (session ? 'Active conversation' : 'No active scenario');
  renderTranscript();

  const status = session?.handoff;
  const visible = Boolean(handoffCopy[status]) && !(status === 'offered' && session.optedOut);
  elements.handoff.hidden = !visible;
  elements.handoffActions.hidden = !visible || status !== 'offered';
  if (visible) {
    [elements.handoffHeading.textContent, elements.handoffCopy.textContent] = handoffCopy[status];
  }
  renderControls();
}

async function perform(action, fallback) {
  if (busy) return false;
  busy = true;
  renderControls();
  showError(null);
  try {
    await action();
    return true;
  } catch (error) {
    showError(error.message || fallback);
    return false;
  } finally {
    busy = false;
    renderSession();
  }
}

async function load() {
  await perform(async () => {
    const [scenariosResult, sessionResult] = await Promise.allSettled([
      request('/api/scenarios'),
      request('/api/session', { missingSession: true }),
    ]);
    if (sessionResult.status === 'fulfilled') session = sessionResult.value;
    if (scenariosResult.status === 'fulfilled') {
      scenarios = scenariosResult.value.scenarios || [];
      if (!scenarios.some(({ id }) => id === selectedScenario)) {
        const resumedScenario = scenarios.find(({ id }) => id === session?.scenarioId);
        selectedScenario = resumedScenario?.id || scenarios[0]?.id || null;
      }
      renderScenarios();
    } else if (!scenarios.length) {
      elements.scenarios.replaceChildren(makeText('p', 'No scenarios loaded.', 'muted'));
    }

    const failures = [
      [scenariosResult, 'Could not load scenarios'],
      [sessionResult, 'Could not restore the current conversation'],
    ];
    const messages = failures.filter(([result]) => result.status === 'rejected')
      .map(([result, message]) => `${message}. ${result.reason.message || 'Please try again.'}`);
    if (messages.length) showError(messages.join(' '), true);
  }, 'Could not load the advisor.');
}

elements.scenarios.addEventListener('click', (event) => {
  const choice = event.target.closest('button[data-scenario-id]');
  if (!choice || busy) return;
  selectedScenario = choice.dataset.scenarioId;
  renderControls();
});

elements.start.addEventListener('click', async () => {
  if (!selectedScenario) return;
  const started = await perform(async () => {
    session = await request('/api/sessions', { method: 'POST', body: { scenarioId: selectedScenario } });
    elements.message.value = '';
  }, 'Could not start a conversation.');
  if (started) elements.message.focus();
});

elements.message.addEventListener('input', renderControls);
elements.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = elements.message.value.trim();
  if (!session || !message) return;
  const sent = await perform(async () => {
    session = await request('/api/session/messages', { method: 'POST', body: { message } });
    elements.message.value = '';
  }, 'Could not send your message.');
  if (sent) elements.message.focus();
});

function decideHandoff(decision) {
  if (session?.handoff !== 'offered' || session.optedOut) return;
  return perform(async () => {
    session = await request('/api/session/handoff', { method: 'POST', body: { decision } });
  }, 'Could not save your handoff choice.');
}

elements.decline.addEventListener('click', () => decideHandoff('decline'));
elements.accept.addEventListener('click', () => decideHandoff('accept'));
elements.optOut.addEventListener('click', () => {
  if (!session || session.optedOut) return;
  return perform(async () => {
    session = await request('/api/session/opt-out', { method: 'POST' });
  }, 'Could not update your outreach preference.');
});
elements.retry.addEventListener('click', load);

load();
