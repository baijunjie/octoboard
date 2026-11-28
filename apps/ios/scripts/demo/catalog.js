const $ = (selector) => document.querySelector(selector);
const status = $('[role="status"]');
const authorization = "Bearer " + location.hash.slice(1);
function post(path, headers = {}) {
  return fetch(path, { method: "POST", headers: { authorization, ...headers } });
}

function element(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}

async function start() {
  const response = await post("/catalog");
  if (!response.ok) throw new Error();
  const { strings: s, current } = await response.json();
  const labels = Object.assign({}, ...Object.values(s.groups));
  const input = $("input");
  document.title = $("h1").textContent = s.title;
  $("#intro").textContent = s.intro;
  input.placeholder = s.search;
  input.setAttribute("aria-label", s.search);
  let category = s.all;
  let busy = false;

  function highlight() {
    document.documentElement.dataset.theme = current.appearance;
    for (const mode of ["light", "dark"]) $("#" + mode).setAttribute("aria-pressed", mode === current.appearance);
    for (const card of document.querySelectorAll("[data-id]")) card.setAttribute("aria-current", card.dataset.id === current.scene);
    status.textContent = s.device + "  /  " + s.current + " · " + labels[current.scene][0];
  }

  async function launch(scene, appearance = current.appearance) {
    if (busy) return;
    busy = true;
    status.textContent = s.loading + " " + labels[scene][0];
    $("main").setAttribute("aria-busy", "true");
    try {
      const result = await post("/launch", { "x-scene": scene, "x-appearance": appearance });
      if (!result.ok) {
        status.textContent = result.status === 409 ? s.busy : s.failed;
        return;
      }
      Object.assign(current, { scene, appearance });
      highlight();
    } catch {
      status.textContent = s.failed;
    } finally {
      busy = false;
      $("main").removeAttribute("aria-busy");
    }
  }

  function render() {
    const query = input.value.trim().toLowerCase();
    const article = $("article");
    article.replaceChildren();
    for (const button of $("nav").children) button.setAttribute("aria-pressed", button.textContent === category);
    for (const [group, scenes] of Object.entries(s.groups)) {
      if (category !== s.all && group !== category) continue;
      const section = document.createElement("section");
      const grid = document.createElement("div");
      grid.className = "grid";
      section.append(element("h2", group), grid);
      const matches = (words) => [group, ...words].join(" ").toLowerCase().includes(query);
      for (const [id, words] of Object.entries(scenes)) {
        if (!matches([id, ...words])) continue;
        const card = document.createElement("button");
        card.dataset.id = id;
        card.append(element("strong", words[0]));
        if (words[1]) card.append(element("small", words[1]));
        card.onclick = () => launch(id);
        grid.append(card);
      }
      for (const words of s.paths[group] ?? []) {
        if (!matches(words)) continue;
        const path = element("p", s.manual + " · " + words[0]);
        path.append(element("small", words[1]));
        section.append(path);
      }
      if (grid.childElementCount || section.childElementCount > 2) article.append(section);
    }
    if (!article.childElementCount) article.append(element("h2", s.none));
    highlight();
  }

  for (const group of [s.all, ...Object.keys(s.groups)]) {
    const button = element("button", group);
    button.onclick = () => {
      category = group;
      input.value = "";
      render();
      window.scrollTo(0, 0);
    };
    $("nav").append(button);
  }
  input.oninput = () => {
    category = s.all;
    render();
    window.scrollTo(0, 0);
  };
  for (const id of ["light", "dark", "again", "home"]) $("#" + id).textContent = s[id];
  $("#again").onclick = () => launch(current.scene);
  $("#home").onclick = () => launch("home");
  for (const mode of ["light", "dark"]) $("#" + mode).onclick = () => launch(current.scene, mode);
  render();
}
start().catch(() => { status.textContent = $("template").content.textContent; });
