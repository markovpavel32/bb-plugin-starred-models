// Page-side fixtures for the native-menu DOM tests: a faithful-enough copy of the
// picker DOM contract observed in the live renderer (portaled radix wrapper ->
// `[role="dialog"]` -> `div.overflow-y-auto.overscroll-contain` -> row buttons
// with a `svg[data-icon="Check"]` icon wrapper, plus React fiber props the
// plugin reads) and a composer/transcript shell for chat churn.
//
// The bundle is loaded with `//# sourceURL=<sourceUrl>`; `window.__sm.scans`
// counts whole-document `document.querySelectorAll` calls whose stack comes from
// that bundle (the plugin's full-document menu scan), and
// `window.__sm.subtreeQueries` / `elementQueries` count element-level
// `querySelector(All)` calls that ran over the transcript container or one of its
// ancestors — the subtree scan a mutation filter must never do.
export const PAGE_PRELUDE = `
window.__sm = {
  scans: 0,
  scanMs: 0,
  elementQueries: 0,
  subtreeQueries: 0,
  bigQueries: 0,
  picked: [],
  toggleCalls: [],
  setSelectionCalls: [],
  editCalls: [],
  selectCalls: [],
  controller: null,
};

(() => {
  const fromPlugin = () => String(new Error().stack || "").includes("native-menu-");

  const originalDocumentQuery = Document.prototype.querySelectorAll;
  Document.prototype.querySelectorAll = function (selector) {
    if (fromPlugin()) {
      const started = performance.now();
      const result = originalDocumentQuery.call(this, selector);
      window.__sm.scans += 1;
      window.__sm.scanMs += performance.now() - started;
      return result;
    }
    return originalDocumentQuery.call(this, selector);
  };

  const noteElementQuery = (element) => {
    window.__sm.elementQueries += 1;
    const host = document.getElementById("transcript-host");
    if (host && element.contains(host)) window.__sm.subtreeQueries += 1;
    // A wide scan: the receiver is not a freshly appended leaf message.
    if (element.getElementsByTagName("*").length > 200) window.__sm.bigQueries += 1;
  };

  for (const method of ["querySelector", "querySelectorAll"]) {
    const original = Element.prototype[method];
    Element.prototype[method] = function (selector) {
      if (fromPlugin()) noteElementQuery(this);
      return original.call(this, selector);
    };
  }
})();

window.__sm.frames = (count) =>
  new Promise((resolve) => {
    let seen = 0;
    const tick = () => (++seen >= count ? resolve(undefined) : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  });

window.__sm.reset = () => {
  window.__sm.scans = 0;
  window.__sm.scanMs = 0;
  window.__sm.elementQueries = 0;
  window.__sm.subtreeQueries = 0;
  window.__sm.bigQueries = 0;
  window.__sm.picked = [];
  window.__sm.toggleCalls = [];
  window.__sm.setSelectionCalls = [];
  window.__sm.editCalls = [];
  window.__sm.selectCalls = [];
};

window.__sm.resetDom = () => {
  window.__sm.controller?.abort();
  window.__sm.controller = null;
  document.body.innerHTML = "";
  document.body.className = "bb-app-shell";
};

window.__sm.buildShell = () => {
  document.body.innerHTML = \`
    <div id="shell">
      <div data-app-composer>
        <button id="model-trigger" aria-expanded="false" aria-label="Provider, model and reasoning"></button>
      </div>
      <div id="transcript" class="min-h-0 flex-1 overflow-y-auto">
        <div id="transcript-host" class="@container/page"></div>
      </div>
    </div>\`;
};

window.__sm.mount = () => {
  window.__sm.controller?.abort();
  window.__sm.controller = new AbortController();
  SMNativeMenu.mountNativeModelMenu(window.__sm.controller.signal);
};

window.__sm.bridge = (options = {}) => {
  const starred = options.starred ?? [];
  const labels = options.labels ?? {};
  const state = {
    starred,
    providerLabels: new Map(Object.entries(labels)),
    composers: [
      {
        key: options.composerKey ?? "composer-1",
        scope: { kind: "new-thread" },
        selection: options.selection ?? null,
        setSelection: async (selection) => {
          window.__sm.setSelectionCalls.push(selection);
        },
      },
    ],
    toggleStar: async (entry) => {
      window.__sm.toggleCalls.push(entry);
    },
  };
  if (options.groups !== undefined) state.groups = options.groups;
  if (options.edit !== undefined) {
    state.edit = async (change) => {
      window.__sm.editCalls.push(change);
      if (typeof options.edit === "function") await options.edit(change);
    };
  }
  if (options.quotas !== undefined) state.quotas = options.quotas;
  if (options.select !== undefined) {
    state.select = async (composer, entry) => {
      window.__sm.selectCalls.push({ composerKey: composer.key ?? null, entry });
      if (typeof options.select === "function") await options.select(composer, entry);
    };
  }
  SMNativeMenu.updateNativeMenuBridge(state);
};

window.__sm.fiber = (element, props, key = null) => {
  element["__reactFiber$sm"] = { key, memoizedProps: props, return: null };
};

window.__sm.rowButton = (modelId, label) => {
  const button = document.createElement("button");
  button.type = "button";
  button.appendChild(document.createTextNode(label));
  const iconWrapper = document.createElement("span");
  iconWrapper.className = "flex shrink-0 items-center gap-1.5";
  const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  check.setAttribute("data-icon", "Check");
  iconWrapper.appendChild(check);
  button.appendChild(iconWrapper);
  window.__sm.fiber(button, { label, selected: false, onClick() {} }, modelId);
  return button;
};

window.__sm.openMenu = (options = {}) => {
  const providerId = options.providerId ?? "openai-codex";
  const models = options.models ?? [
    { id: "gpt-5-6-luna", name: "GPT-5.6 Luna" },
    { id: "gpt-6-sol", name: "GPT-6 Sol" },
    { id: "gpt-6-terra", name: "GPT-6 Terra" },
  ];

  let wrapper = options.reuseWrapper ? document.querySelector("[data-radix-popper-content-wrapper]") : null;
  if (!wrapper) {
    wrapper = document.createElement("div");
    wrapper.setAttribute("data-radix-popper-content-wrapper", "");
    document.body.appendChild(wrapper);
  } else {
    wrapper.replaceChildren();
  }

  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("data-bb-portaled-overlay", "");

  const search = document.createElement("input");
  search.setAttribute("aria-label", "Search models");
  dialog.appendChild(search);

  const listbox = document.createElement("div");
  listbox.className = "overflow-y-auto overscroll-contain";
  dialog.appendChild(listbox);
  wrapper.appendChild(dialog);

  window.__sm.fiber(listbox, {
    providerId,
    providerLabel: "Provider",
    modelValue: models[0]?.id ?? "",
    isPreviewing: false,
    onModelSelect: (model) => window.__sm.picked.push(model),
    navRows: [],
  });

  for (const model of models) listbox.appendChild(window.__sm.rowButton(model.id, model.name));

  // Escape closes the fake menu the way BB does, for closeOpenDialog().
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") dialog.remove();
  });

  return { wrapper, dialog, listbox, search };
};

window.__sm.openSubmenu = (models) => {
  const popper = document.createElement("div");
  popper.setAttribute("data-radix-popper-content-wrapper", "");
  popper.setAttribute("data-sm-test-submenu", "true");
  for (const model of models) popper.appendChild(window.__sm.rowButton(model.id, model.name));
  document.body.appendChild(popper);
  return popper;
};

window.__sm.appendChatChunk = (index) => {
  const host = document.getElementById("transcript-host");
  const row = document.createElement("div");
  row.className = "synthetic-stream-message";
  const body = document.createElement("div");
  body.textContent = "streaming chunk " + index;
  for (let token = 0; token < 6; token += 1) {
    const span = document.createElement("span");
    span.textContent = "tok" + token;
    body.appendChild(span);
  }
  row.appendChild(body);
  host.appendChild(row);
};

// A long thread: N messages, 8 text nodes each, like a real transcript.
window.__sm.seedChat = (count) => {
  const host = document.getElementById("transcript-host");
  for (let index = 0; index < count; index += 1) {
    const row = document.createElement("div");
    row.className = "seeded-message";
    const body = document.createElement("div");
    body.className = "seeded-message-body";
    for (let part = 0; part < 8; part += 1) {
      const span = document.createElement("span");
      span.textContent = "message " + index + " part " + part;
      body.appendChild(span);
    }
    row.appendChild(body);
    host.appendChild(row);
  }
};

// One flush of N streamed chunks: N mutation records in one frame.
window.__sm.appendChatBatch = (size, offset) => {
  for (let index = 0; index < size; index += 1) window.__sm.appendChatChunk(offset + index);
};

window.__sm.count = (selector) => document.querySelectorAll(selector).length;
window.__sm.starred = (providerId, model, displayName) => ({ providerId, model, displayName });
window.__sm.starredV2 = (providerId, model, displayName, extra = {}) => ({
  providerId,
  model,
  displayName,
  ...extra,
});
window.__sm.group = (id, name, collapsed = false) => ({ id, name, collapsed });
`;
