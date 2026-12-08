const $ = id => document.getElementById(id);

async function api(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined
  });

  const result = await response.json();

  if (!response.ok) {
    throw new Error(result.error || "Something went wrong");
  }

  return result;
}

let players = [];
let isAdmin = false;

function element(tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

function button(text, callback) {
  const b = element("button", text);
  b.type = "button";
  b.addEventListener("click", callback);
  return b;
}

function showMessage(id, message) {
  $(id).textContent = message;
}

async function loadPlayers() {
  try {
    players = await api("/api/players");

    $("totalPlayers").textContent = players.length;

    $("totalGlory").textContent =
      players.reduce((sum, p) => sum + Number(p.weekly_glory), 0)
        .toLocaleString();

    renderLeaderboard();
    if (isAdmin) renderAdminPlayers();

  } catch (error) {
    $("leaderboard").textContent = error.message;
  }
}

function renderLeaderboard() {
  const list = $("leaderboard");
  list.replaceChildren();

  const query = $("search").value.toLowerCase();

  const filtered = players.filter(p =>
    p.name.toLowerCase().includes(query) ||
    p.uid.includes(query)
  );

  if (!filtered.length) {
    list.textContent = "No players found";
    return;
  }

  filtered.forEach((p, index) => {
    const item = element("div", "", "player");

    const info = document.createElement("div");
    const rank = element("strong", `#${index + 1} `);
    const name = element("span", p.name);
    const uid = element("small", `UID: ${p.uid}`);

    info.append(rank, name, document.createElement("br"), uid);

    const glory = element(
      "strong",
      Number(p.weekly_glory).toLocaleString() + " Glory"
    );

    item.append(info, glory);
    list.append(item);
  });
}

function renderAdminPlayers() {
  const list = $("adminPlayers");
  list.replaceChildren();

  players.forEach(p => {
    const item = element("div", "", "player");

    const info = element(
      "div",
      `${p.name} | ${p.weekly_glory} Glory`
    );

    const update = button("+ GLORY", async () => {
      const value = prompt("Verified Glory amount:");

      if (value === null) return;

      const amount = Number(value);

      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000) {
        alert("Enter a valid Glory amount");
        return;
      }

      try {
        await api(`/api/players/${p.id}/glory`, "POST", {
          amount
        });

        await loadPlayers();
        await loadHistory();
        alert("Glory updated successfully!");
      } catch (error) {
        alert(error.message);
      }
    });

    const remove = button("DELETE", async () => {
      if (!confirm(`Delete ${p.name}?`)) return;

      try {
        await api(`/api/players/${p.id}`, "DELETE");
        await loadPlayers();
        await loadHistory();
      } catch (error) {
        alert(error.message);
      }
    });

    item.append(info, update, remove);
    list.append(item);
  });
}

async function loadHistory() {
  try {
    const history = await api("/api/history");
    const list = $("history");
    list.replaceChildren();

    history.forEach(h => {
      const item = element(
        "div",
        `${h.name} | +${h.amount} Glory | ${new Date(h.created_at).toLocaleString()}`,
        "player"
      );
      list.append(item);
    });

    if (!history.length) {
      list.textContent = "No history yet";
    }
  } catch (error) {
    showMessage("history", error.message);
  }
}

function showAdmin(value) {
  isAdmin = value;
  $("loginPanel").classList.toggle("hidden", value);
  $("adminPanel").classList.toggle("hidden", !value);
}

$("search").addEventListener("input", renderLeaderboard);

$("loginBtn").addEventListener("click", async () => {
  const username = $("username").value.trim();
  const password = $("password").value;

  try {
    await api("/api/login", "POST", { username, password });
    $("password").value = "";
    showAdmin(true);
    await loadPlayers();
    await loadHistory();
    showMessage("loginMessage", "Login successful");
  } catch (error) {
    showMessage("loginMessage", error.message);
  }
});

$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/logout", "POST");
    showAdmin(false);
    await loadPlayers();
  } catch (error) {
    alert(error.message);
  }
});

$("addBtn").addEventListener("click", async () => {
  const uid = $("uid").value.trim();
  const name = $("name").value.trim();

  if (!uid || !name) {
    alert("Enter UID and player name");
    return;
  }

  try {
    await api("/api/players", "POST", { uid, name });

    $("uid").value = "";
    $("name").value = "";

    await loadPlayers();
    alert("Player added successfully!");
  } catch (error) {
    alert(error.message);
  }
});

async function initialize() {
  try {
    const status = await api("/api/me");
    showAdmin(status.admin);

    if (status.admin) {
      await loadHistory();
    }

    await loadPlayers();
  } catch {
    showAdmin(false);
  }
}

initialize();
