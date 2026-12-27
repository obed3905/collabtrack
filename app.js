const STATUSES = [
  { id: "not-started", label: "Not started" },
  { id: "in-progress", label: "In progress" },
  { id: "in-review", label: "In review" },
  { id: "completed", label: "Completed" },
];

const ui = {
  view: "overview",
  authMode: "login",
  projectId: null,
  memberId: null,
  notice: null,
  noticeTimer: null,
  projectQuery: "",
  memberQuery: "",
  projectFilter: "all",
  showMemberForm: false,
  showProjectForm: false,
  loginError: "",
  loginEmail: "",
  draftRating: 0,
};

function emptyState() {
  return { currentUser: null, users: [], projects: [], assignments: [], feedback: [] };
}

let state = emptyState();
let busy = false;

async function api(path, { method = "GET", body } = {}) {
  let response;
  try {
    const options = { method, credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    response = await fetch(path, options);
  } catch {
    const error = new Error("Cannot reach the CollabTrack server.");
    error.status = 0;
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Something went wrong.");
    error.status = response.status;
    throw error;
  }
  return data;
}

async function refresh() {
  state = await api("/api/state");
}

function isoDaysFromNow(days) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function sessionUser() {
  return state.currentUser;
}

function isAdmin() {
  return sessionUser()?.role === "admin";
}

function getUser(id) {
  return state.users.find((user) => user.id === id) || null;
}

function getProject(id) {
  return state.projects.find((project) => project.id === id) || null;
}

function members() {
  return state.users.filter((user) => user.role === "member");
}

function membersOf(projectId) {
  return state.assignments
    .filter((item) => item.projectId === projectId)
    .map((item) => getUser(item.memberId))
    .filter(Boolean);
}

function projectsOf(memberId) {
  return state.assignments
    .filter((item) => item.memberId === memberId)
    .map((item) => getProject(item.projectId))
    .filter(Boolean)
    .sort((a, b) => (a.deadline || "").localeCompare(b.deadline || ""));
}

function feedbackList(filter = {}) {
  return state.feedback
    .filter((item) => (filter.projectId ? item.projectId === filter.projectId : true))
    .filter((item) => (filter.memberId ? item.memberId === filter.memberId : true))
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function statusLabel(id) {
  return STATUSES.find((status) => status.id === id)?.label || id;
}

function isOverdue(project) {
  if (!project?.deadline || project.status === "completed") return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(`${project.deadline}T00:00:00`) < today;
}

function needsAttention(project) {
  return isOverdue(project) || membersOf(project.id).length === 0 || project.status === "in-review";
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function initials(name) {
  return String(name || "?")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

function avatarClass(name) {
  const palette = ["c1", "c2", "c3", "c4", "c5"];
  const total = Array.from(String(name)).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return palette[total % palette.length];
}

function avatar(name, size = "") {
  const cls = ["avatar", avatarClass(name), size].filter(Boolean).join(" ");
  return `<span class="${cls}" title="${esc(name)}">${esc(initials(name))}</span>`;
}

function formatDay(isoDate) {
  if (!isoDate) return "No deadline";
  const date = new Date(`${isoDate}T00:00:00`);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatWhen(iso) {
  const date = new Date(iso);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function starsText(rating) {
  const score = Math.max(0, Math.min(5, Number(rating) || 0));
  return `${"★".repeat(score)}${"☆".repeat(5 - score)}`;
}

function progressClass(progress) {
  if (progress >= 80) return "";
  if (progress >= 40) return "warn";
  return "hot";
}

function notify(message) {
  ui.notice = message;
  render();
  clearTimeout(ui.noticeTimer);
  ui.noticeTimer = setTimeout(() => {
    ui.notice = null;
    document.querySelector(".toast")?.remove();
  }, 3200);
}

function visibleProjects() {
  const user = sessionUser();
  let list = state.projects.slice();
  if (user.role !== "admin") {
    const allowed = new Set(
      state.assignments.filter((item) => item.memberId === user.id).map((item) => item.projectId)
    );
    list = list.filter((project) => allowed.has(project.id));
  }
  if (ui.projectFilter === "overdue") list = list.filter(isOverdue);
  else if (ui.projectFilter !== "all") list = list.filter((project) => project.status === ui.projectFilter);
  const query = ui.projectQuery.trim().toLowerCase();
  if (query) {
    list = list.filter((project) => {
      const people = membersOf(project.id).map((member) => member.name.toLowerCase()).join(" ");
      return [project.name, project.description, people].join(" ").toLowerCase().includes(query);
    });
  }
  return list.sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
}

function openProject(id) {
  const project = getProject(id);
  const user = sessionUser();
  if (!project) return;
  if (user.role !== "admin" && !membersOf(project.id).some((member) => member.id === user.id)) return;
  ui.view = "project";
  ui.projectId = id;
  ui.draftRating = 0;
  render();
}

function openMember(id) {
  if (!isAdmin() || !getUser(id)) return;
  ui.view = "member";
  ui.memberId = id;
  ui.draftRating = 0;
  render();
}

function goto(view) {
  ui.view = view;
  ui.draftRating = 0;
  render();
}

function renderLogin() {
  const isRegister = ui.authMode === "register";
  return `
    <section class="login">
      <div class="login-story">
        <div class="brand-lockup"><span class="mark">Ct</span><span class="brand-name">CollabTrack</span></div>
        <div>
          <h1>Keep every project with the person doing the work.</h1>
          <p>Add members, hand them a project, follow the status, and leave feedback they can read when they sign in.</p>
          <div class="story-points">
            <div><span class="num">1</span><div><strong>Add the team</strong><span>Create a member account for each person on the work.</span></div></div>
            <div><span class="num">2</span><div><strong>Assign the project</strong><span>Attach one or more members to each project.</span></div></div>
            <div><span class="num">3</span><div><strong>Track and respond</strong><span>Update progress, then leave a rating and a note.</span></div></div>
          </div>
        </div>
        <p>Accounts, projects, and feedback are stored in the CollabTrack database.</p>
      </div>
      <div class="login-panel">
        <form class="login-card stack" data-form="${isRegister ? "register" : "login"}">
          <h2>${isRegister ? "Create account" : "Sign in"}</h2>
          <p class="quiet">${
            isRegister
              ? "Create a member account to see assigned projects and feedback."
              : "Use an admin account to run the workspace, or a member account to see assigned work and feedback."
          }</p>
          ${ui.loginError ? `<p class="banner-error">${esc(ui.loginError)}</p>` : ""}
          ${isRegister ? `
            <label>Full name<input name="name" required maxlength="80" placeholder="Abena Sarkodie"></label>
            <label>Title<input name="title" required maxlength="80" placeholder="Research assistant"></label>
            <label>Department<input name="department" required maxlength="80" placeholder="Research"></label>
          ` : ""}
          <label>Email<input name="email" type="email" autocomplete="username" required value="${esc(ui.loginEmail)}" placeholder="admin@collabtrack.app"></label>
          <label>Password
           <div class="password-wrap">
            <input name="password" type="password" autocomplete="${isRegister ? "new-password" : "current-password"}" required minlength="${isRegister ? "4" : "1"}" placeholder="${isRegister ? "At least 4 characters" : "admin123"}">
            <button class="password-toggle" type="button" data-action="toggle-password" aria-label="Show password" aria-pressed="false">Show</button>
           </div>
          </label>
          <button class="btn primary full" type="submit">${isRegister ? "Create account" : "Sign in"}</button>
          <button class="btn ghost full" type="button" data-action="toggle-auth-mode">${
            isRegister ? "Already have an account? Sign in" : "Need an account? Create one"
          }</button>
          ${!isRegister ? `
            <label>Account type
             <select name="role">
              <option value="member">Member (view assigned projects & feedback)</option>
              <option value="admin">Admin (manage members, projects & feedback)</option>
             </select>
            </label>
          ` : ""}
        </form>
      </div>
    </section>
  `;
}

function navButton(id, label, badge = "") {
  const active = ui.view === id || (id === "projects" && ui.view === "project") || (id === "members" && ui.view === "member");
  return `<button class="side-link${active ? " active" : ""}" type="button" data-action="goto" data-view="${id}">${label}${badge}</button>`;
}

function renderShell(content) {
  const user = sessionUser();
  const feedbackCount = user.role === "member"
    ? feedbackList({ memberId: user.id }).length
    : 0;
  const badge = feedbackCount ? `<span class="count-pill">${feedbackCount}</span>` : "";
  return `
    <div class="shell">
      <aside class="sidebar">
        <div class="brand-lockup"><span class="mark">Ct</span><span class="brand-name">CollabTrack</span></div>
        <nav class="side-nav">
          ${navButton("overview", "Overview")}
          ${navButton("projects", user.role === "admin" ? "Projects" : "My projects")}
          ${navButton("feedback", "Feedback", badge)}
          ${user.role === "admin" ? navButton("members", "Members") : ""}
        </nav>
        <div class="sidebar-foot">
          <div class="who">${avatar(user.name)}<div><strong>${esc(user.name)}</strong><small>${esc(user.role === "admin" ? "Administrator" : user.title)}</small></div></div>
          ${user.role === "admin" ? `<button class="btn light" type="button" data-action="reset-data">Reset sample data</button>` : ""}
          <button class="btn light" type="button" data-action="logout">Sign out</button>
        </div>
      </aside>
      <main class="main">
        ${ui.notice ? `<div class="toast" role="status">${esc(ui.notice)}</div>` : ""}
        ${content}
      </main>
    </div>
  `;
}

function renderOverview() {
  const user = sessionUser();
  if (user.role !== "admin") return renderMemberOverview(user);
  const people = members();
  const active = state.projects.filter((project) => project.status !== "completed");
  const attention = state.projects.filter(needsAttention);
  const recentFeedback = feedbackList().slice(0, 4);
  return `
    <header class="page-head">
      <div>
        <h1>Good to see you, ${esc(user.name.split(" ")[0])}.</h1>
        <p>Add people, assign their projects, and keep feedback next to the work.</p>
      </div>
      <div class="split">
        <button class="btn ghost" type="button" data-action="goto" data-view="members" data-open="member-form">Add a member</button>
        <button class="btn primary" type="button" data-action="goto" data-view="projects" data-open="project-form">New project</button>
      </div>
    </header>
    <section class="stats">
      <article class="stat"><span>Members</span><strong>${people.length}</strong></article>
      <article class="stat"><span>Active projects</span><strong>${active.length}</strong></article>
      <article class="stat"><span>Needs attention</span><strong>${attention.length}</strong>${attention.length ? `<em>${attention.filter(isOverdue).length} overdue</em>` : ""}</article>
      <article class="stat"><span>Feedback notes</span><strong>${state.feedback.length}</strong></article>
    </section>
    <section class="grid-2">
      <div class="panel">
        <div class="panel-head"><h2>Projects to watch</h2><button class="btn small ghost" type="button" data-action="goto" data-view="projects">Open board</button></div>
        <div class="list">
          ${attention.length ? attention.map(renderProjectRow).join("") : `<p class="empty">Every project has an owner and is on schedule.</p>`}
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Latest feedback</h2><button class="btn small ghost" type="button" data-action="goto" data-view="feedback">Write a note</button></div>
        <div class="feed">${recentFeedback.length ? recentFeedback.map(renderFeedbackCard).join("") : `<p class="empty">No feedback yet.</p>`}</div>
      </div>
    </section>
  `;
}

function renderMemberOverview(user) {
  const mine = projectsOf(user.id);
  const notes = feedbackList({ memberId: user.id });
  const avg = mine.length ? Math.round(mine.reduce((sum, project) => sum + project.progress, 0) / mine.length) : 0;
  return `
    <header class="page-head">
      <div>
        <h1>Your work, ${esc(user.name.split(" ")[0])}.</h1>
        <p>These are the projects assigned to you, plus the feedback your lead has left.</p>
      </div>
    </header>
    <section class="stats">
      <article class="stat"><span>Assigned projects</span><strong>${mine.length}</strong></article>
      <article class="stat"><span>Average progress</span><strong>${avg}%</strong></article>
      <article class="stat"><span>In review</span><strong>${mine.filter((project) => project.status === "in-review").length}</strong></article>
      <article class="stat"><span>Feedback notes</span><strong>${notes.length}</strong></article>
    </section>
    <section class="grid-2">
      <div class="panel">
        <h2>Assigned projects</h2>
        <div class="list">${mine.length ? mine.map(renderProjectRow).join("") : `<p class="empty">Nothing is assigned to you yet.</p>`}</div>
      </div>
      <div class="panel">
        <h2>Recent feedback</h2>
        <div class="feed">${notes.slice(0, 4).map(renderFeedbackCard).join("") || `<p class="empty">No feedback yet.</p>`}</div>
      </div>
    </section>
  `;
}

function renderProjectRow(project) {
  const people = membersOf(project.id);
  const due = isOverdue(project) ? `<span class="badge overdue">Overdue</span>` : `<span class="meta">${esc(formatDay(project.deadline))}</span>`;
  return `
    <button class="project-row" type="button" data-action="open-project" data-id="${project.id}">
      ${avatar(project.name)}
      <span>
        <b>${esc(project.name)}</b>
        <span class="meta">${esc(statusLabel(project.status))} · ${project.progress}% · ${people.length ? esc(people.map((person) => person.name.split(" ")[0]).join(", ")) : "Unassigned"}</span>
      </span>
      ${due}
    </button>
  `;
}

function renderMembers() {
  const query = ui.memberQuery.trim().toLowerCase();
  const people = members().filter((person) => {
    const blob = `${person.name} ${person.email} ${person.department} ${person.title}`.toLowerCase();
    return blob.includes(query);
  });
  return `
    <header class="page-head">
      <div>
        <h1>Members</h1>
        <p>Add the people who will take on project work. Open a member to assign projects and review their feedback.</p>
      </div>
      <button class="btn primary" type="button" data-action="toggle-member-form">${ui.showMemberForm ? "Close form" : "Add member"}</button>
    </header>
    ${ui.showMemberForm ? renderMemberForm() : ""}
    <div class="tools">
      <input class="search" type="search" placeholder="Search members" value="${esc(ui.memberQuery)}" data-action="search-members">
    </div>
    <div class="panel table-wrap">
      <table>
        <thead><tr><th>Member</th><th>Department</th><th>Projects</th><th></th></tr></thead>
        <tbody>
          ${people.length ? people.map((person) => `
            <tr class="click-row" data-action="open-member" data-id="${person.id}">
              <td><div class="who">${avatar(person.name)}<div><b>${esc(person.name)}</b><span class="meta">${esc(person.email)}</span></div></div></td>
              <td>${esc(person.department)}<div class="meta">${esc(person.title)}</div></td>
              <td>${projectsOf(person.id).length}</td>
              <td><button class="btn small ghost" type="button" data-action="open-member" data-id="${person.id}">Track</button></td>
            </tr>
          `).join("") : `<tr><td colspan="4"><p class="empty">No members match that search.</p></td></tr>`}
        </tbody>
      </table>
    </div>
  `;
}

function renderMemberForm() {
  return `
    <form class="panel inline-form form-grid two" data-form="add-member">
      <label>Full name<input name="name" required maxlength="80" placeholder="Abena Sarkodie"></label>
      <label>Email<input name="email" type="email" required placeholder="abena@collabtrack.app"></label>
      <label>Title<input name="title" required maxlength="80" placeholder="Research assistant"></label>
      <label>Department<input name="department" required maxlength="80" placeholder="Research"></label>
      <label>Temporary password<input name="password" required minlength="4" value="member123"></label>
      <div class="split" style="align-items:end">
        <button class="btn primary" type="submit">Save member</button>
      </div>
      <p class="note" style="grid-column: 1 / -1">Share the email and password with them so they can sign in and read feedback.</p>
    </form>
  `;
}

function renderMemberDetail() {
  const person = getUser(ui.memberId);
  if (!person) return `<p class="empty">That member is no longer in the workspace.</p>`;
  const assigned = projectsOf(person.id);
  const openProjects = state.projects.filter((project) => !assigned.some((item) => item.id === project.id));
  const notes = feedbackList({ memberId: person.id });
  return `
    <button class="back" type="button" data-action="goto" data-view="members">← All members</button>
    <div class="member-hero">
      ${avatar(person.name, "lg")}
      <div>
        <h1>${esc(person.name)}</h1>
        <p class="lede">${esc(person.title)} · ${esc(person.department)} · ${esc(person.email)}</p>
      </div>
    </div>
    <section class="grid-2">
      <div class="stack">
        <form class="panel form-grid two" data-form="edit-member">
          <input type="hidden" name="id" value="${person.id}">
          <label>Name<input name="name" required value="${esc(person.name)}"></label>
          <label>Title<input name="title" required value="${esc(person.title)}"></label>
          <label>Department<input name="department" required value="${esc(person.department)}"></label>
          <label>New password<input name="password" minlength="4" placeholder="Leave blank to keep the current password" autocomplete="new-password"></label>
          <div class="split" style="grid-column: 1 / -1">
            <button class="btn primary" type="submit">Save profile</button>
            <button class="btn danger" type="button" data-action="delete-member" data-id="${person.id}">Remove member</button>
          </div>
        </form>
        <div class="panel">
          <h2>Assigned projects</h2>
          <form class="split" data-form="assign-member" style="margin-bottom:12px">
            <input type="hidden" name="memberId" value="${person.id}">
            <select name="projectId" required>
              <option value="">Assign a project…</option>
              ${openProjects.map((project) => `<option value="${project.id}">${esc(project.name)}</option>`).join("")}
            </select>
            <button class="btn primary" type="submit">Assign</button>
          </form>
          <div class="list">
            ${assigned.length ? assigned.map((project) => `
              <div class="project-row">
                <button class="btn small ghost" type="button" data-action="open-project" data-id="${project.id}">Open</button>
                <span><b>${esc(project.name)}</b><span class="meta">${esc(statusLabel(project.status))} · ${project.progress}% · Due ${esc(formatDay(project.deadline))}</span></span>
                <button class="btn small ghost" type="button" data-action="unassign" data-project="${project.id}" data-member="${person.id}">Remove</button>
              </div>
            `).join("") : `<p class="empty">No projects assigned yet.</p>`}
          </div>
        </div>
      </div>
      <div class="panel">
        <h2>Feedback for ${esc(person.name.split(" ")[0])}</h2>
        ${renderFeedbackForm(assigned, person.id)}
        <div class="feed" style="margin-top:12px">${notes.map(renderFeedbackCard).join("") || `<p class="empty">No notes for this member yet.</p>`}</div>
      </div>
    </section>
  `;
}

function renderProjects() {
  const list = visibleProjects();
  const admin = isAdmin();
  const filters = [
    ["all", "All"],
    ...STATUSES.map((status) => [status.id, status.label]),
    ["overdue", "Overdue"],
  ];
  return `
    <header class="page-head">
      <div>
        <h1>${admin ? "Projects" : "My projects"}</h1>
        <p>${admin ? "Create a project, put members on it, and move it across the board as the work changes." : "Open a project to see its status and the feedback addressed to you."}</p>
      </div>
      ${admin ? `<button class="btn primary" type="button" data-action="toggle-project-form">${ui.showProjectForm ? "Close form" : "New project"}</button>` : ""}
    </header>
    ${ui.showProjectForm ? renderProjectForm() : ""}
    <div class="tools">
      <input class="search" type="search" placeholder="Search projects or people" value="${esc(ui.projectQuery)}" data-action="search-projects">
      <div class="chips">
        ${filters.map(([id, label]) => `<button class="chip${ui.projectFilter === id ? " active" : ""}" type="button" data-action="filter-projects" data-filter="${id}">${label}</button>`).join("")}
      </div>
    </div>
    <section class="board">
      ${STATUSES.map((status) => {
        const cards = list.filter((project) => project.status === status.id);
        return `
          <div class="column">
            <header><span>${status.label}</span><span class="badge">${cards.length}</span></header>
            <div class="cards">
              ${cards.length ? cards.map(renderBoardCard).join("") : `<p class="empty">Nothing here</p>`}
            </div>
          </div>
        `;
      }).join("")}
    </section>
  `;
}

function renderProjectForm() {
  return `
    <form class="panel inline-form form-grid two" data-form="add-project">
      <label>Project name<input name="name" required maxlength="80" placeholder="Orientation week plan"></label>
      <label>Priority
        <select name="priority">
          <option value="low">Low</option>
          <option value="medium" selected>Medium</option>
          <option value="high">High</option>
        </select>
      </label>
      <label>Deadline<input name="deadline" type="date" required value="${isoDaysFromNow(14)}"></label>
      <label>Starting status
        <select name="status">
          ${STATUSES.map((status) => `<option value="${status.id}">${status.label}</option>`).join("")}
        </select>
      </label>
      <label style="grid-column: 1 / -1">Description<textarea name="description" required maxlength="400" placeholder="What does done look like?"></textarea></label>
      <div><button class="btn primary" type="submit">Create project</button></div>
    </form>
  `;
}

function renderBoardCard(project) {
  const people = membersOf(project.id);
  return `
    <button class="board-card" type="button" data-action="open-project" data-id="${project.id}">
      <span class="card-top">
        <b>${esc(project.name)}</b>
        <span class="badge ${esc(project.priority)}">${esc(project.priority)}</span>
      </span>
      <span class="progress ${progressClass(project.progress)}" aria-label="${project.progress} percent"><span style="width:${project.progress}%"></span></span>
      <span class="card-foot">
        <span class="avatars">${people.length ? people.map((person) => avatar(person.name, "sm")).join("") : `<span class="badge">Unassigned</span>`}</span>
        <span class="${isOverdue(project) ? "badge overdue" : "meta"}">${isOverdue(project) ? "Overdue" : esc(formatDay(project.deadline))}</span>
      </span>
    </button>
  `;
}

function renderProjectDetail() {
  const project = getProject(ui.projectId);
  if (!project) return `<p class="empty">That project is no longer available.</p>`;
  const user = sessionUser();
  const people = membersOf(project.id);
  const admin = user.role === "admin";
  const notes = feedbackList({ projectId: project.id, memberId: admin ? undefined : user.id });
  const available = members().filter((person) => !people.some((assigned) => assigned.id === person.id));
  return `
    <button class="back" type="button" data-action="goto" data-view="projects">← Projects</button>
    <header class="detail-head">
      <h1>${esc(project.name)}</h1>
      <p class="lede">${esc(project.description)}</p>
    </header>
    ${admin ? `
      <section class="track-bar">
        <label>Status
          <select data-action="set-status" data-id="${project.id}">
            ${STATUSES.map((status) => `<option value="${status.id}"${status.id === project.status ? " selected" : ""}>${status.label}</option>`).join("")}
          </select>
        </label>
        <div class="range-field">Progress
          <input type="range" min="0" max="100" value="${project.progress}" data-action="set-progress" data-id="${project.id}">
          <output>${project.progress}%</output>
        </div>
        <div class="range-field">Deadline
          <strong class="${isOverdue(project) ? "badge overdue" : ""}">${esc(formatDay(project.deadline))}</strong>
          <span class="badge ${esc(project.priority)}">${esc(project.priority)} priority</span>
        </div>
      </section>
      <form class="panel inline-form form-grid two" data-form="edit-project">
        <input type="hidden" name="id" value="${project.id}">
        <label>Name<input name="name" required value="${esc(project.name)}"></label>
        <label>Priority
          <select name="priority">
            ${["low", "medium", "high"].map((priority) => `<option value="${priority}"${priority === project.priority ? " selected" : ""}>${priority}</option>`).join("")}
          </select>
        </label>
        <label>Deadline<input type="date" name="deadline" required value="${esc(project.deadline)}"></label>
        <label style="grid-column: 1 / -1">Description<textarea name="description" required>${esc(project.description)}</textarea></label>
        <div class="split">
          <button class="btn primary" type="submit">Save details</button>
          <button class="btn danger" type="button" data-action="delete-project" data-id="${project.id}">Delete project</button>
        </div>
      </form>
    ` : `
      <section class="stats">
        <article class="stat"><span>Status</span><strong style="font-size:1.4rem">${esc(statusLabel(project.status))}</strong></article>
        <article class="stat"><span>Progress</span><strong>${project.progress}%</strong></article>
        <article class="stat"><span>Deadline</span><strong style="font-size:1.4rem">${esc(formatDay(project.deadline))}</strong></article>
        <article class="stat"><span>Priority</span><strong style="font-size:1.4rem">${esc(project.priority)}</strong></article>
      </section>
      <div class="progress ${progressClass(project.progress)}" style="margin-bottom:16px"><span style="width:${project.progress}%"></span></div>
    `}
    <section class="grid-2">
      <div class="panel">
        <h2>Team</h2>
        ${admin ? (available.length ? `
          <form class="split" data-form="assign-project" style="margin-bottom:12px">
            <input type="hidden" name="projectId" value="${project.id}">
            <select name="memberId" required>
              <option value="">Add a member…</option>
              ${available.map((person) => `<option value="${person.id}">${esc(person.name)} · ${esc(person.department)}</option>`).join("")}
            </select>
            <button class="btn primary" type="submit">Assign</button>
          </form>
        ` : `<p class="note">${members().length ? "Every member is already on this project." : "Add a member before assigning this project."}</p>`) : ""}
        <div class="list">
          ${people.length ? people.map((person) => `
            <div class="person-row">
              ${avatar(person.name)}
              <span><b>${esc(person.name)}</b><span class="meta">${esc(person.title)}</span></span>
              ${admin ? `<button class="btn small ghost" type="button" data-action="unassign" data-project="${project.id}" data-member="${person.id}">Remove</button>` : ""}
            </div>
          `).join("") : `<p class="empty">No members assigned yet.</p>`}
        </div>
      </div>
      <div class="panel">
        <h2>${admin ? "Feedback" : "Feedback for you"}</h2>
        ${admin ? renderFeedbackForm(people, "", project.id) : ""}
        <div class="feed" ${admin ? `style="margin-top:12px"` : ""}>${notes.map((item) => renderFeedbackCard(item, admin)).join("") || `<p class="empty">No feedback on this project yet.</p>`}</div>
      </div>
    </section>
  `;
}

function renderFeedbackForm(people, fixedMemberId = "", fixedProjectId = "") {
  if (!people.length) {
    const hint = fixedMemberId ? "Assign a project before leaving feedback." : "Assign a member before leaving feedback.";
    return `<p class="note">${hint}</p>`;
  }
  const projectOptions = fixedProjectId
    ? ""
    : `<label>Project<select name="projectId" required>${people.map((project) => `<option value="${project.id}">${esc(project.name)}</option>`).join("")}</select></label>`;
  const memberField = fixedMemberId
    ? `<input type="hidden" name="memberId" value="${fixedMemberId}">`
    : `<label>Member<select name="memberId" required>${people.map((person) => `<option value="${person.id}">${esc(person.name)}</option>`).join("")}</select></label>`;
  return `
    <form class="composer" data-form="add-feedback">
      ${fixedProjectId ? `<input type="hidden" name="projectId" value="${fixedProjectId}">` : projectOptions}
      ${memberField}
      <div>
        <span class="note">Rating</span>
        <div class="stars">
          ${[1, 2, 3, 4, 5].map((score) => `<button class="star${score <= ui.draftRating ? " is-on" : ""}" type="button" data-action="set-rating" data-rating="${score}" aria-label="${score} star${score > 1 ? "s" : ""}">★</button>`).join("")}
        </div>
      </div>
      <label>Note<textarea name="message" required maxlength="600" placeholder="What should they keep, change, or finish next?"></textarea></label>
      <button class="btn primary" type="submit">Save feedback</button>
    </form>
  `;
}

function renderFeedbackCard(item, canDelete = false) {
  const project = getProject(item.projectId);
  const member = getUser(item.memberId);
  const author = getUser(item.authorId);
  return `
    <article class="feed-card">
      <div>
        <b>${esc(project?.name || "Removed project")}</b>
        <span class="meta">${esc(member?.name || "Former member")} · ${esc(starsText(item.rating))} · ${esc(author?.name || "Admin")} · ${esc(formatWhen(item.createdAt))}</span>
        <p>${esc(item.message)}</p>
      </div>
      ${canDelete && isAdmin() ? `<button class="btn small ghost" type="button" data-action="delete-feedback" data-id="${item.id}">Delete</button>` : ""}
    </article>
  `;
}

function renderFeedbackPage() {
  const user = sessionUser();
  const admin = user.role === "admin";
  const notes = feedbackList(admin ? {} : { memberId: user.id });
  const people = members();
  return `
    <header class="page-head">
      <div>
        <h1>Feedback</h1>
        <p>${admin ? "Leave a note on the member doing the work. They will see it the next time they sign in." : "Notes your lead has left on the projects assigned to you."}</p>
      </div>
    </header>
    <section class="grid-2">
      ${admin ? `<div class="panel"><h2>New feedback</h2>${renderFeedbackComposer(people)}</div>` : ""}
      <div class="panel" ${admin ? "" : `style="grid-column: 1 / -1"`}>
        <h2>${admin ? "All notes" : "Your notes"}</h2>
        <div class="feed">${notes.map((item) => renderFeedbackCard(item, admin)).join("") || `<p class="empty">No feedback yet.</p>`}</div>
      </div>
    </section>
  `;
}

function renderFeedbackComposer(people) {
  const pairs = [];
  state.assignments.forEach((item) => {
    const project = getProject(item.projectId);
    const member = getUser(item.memberId);
    if (project && member) pairs.push({ project, member });
  });
  if (!pairs.length) return `<p class="note">Assign a member to a project before writing feedback.</p>`;
  return `
    <form class="composer" data-form="add-feedback">
      <label>Project and member
        <select name="pair" required>
          ${pairs.map((pair) => `<option value="${pair.project.id}|${pair.member.id}">${esc(pair.project.name)} — ${esc(pair.member.name)}</option>`).join("")}
        </select>
      </label>
      <div>
        <span class="note">Rating</span>
        <div class="stars">
          ${[1, 2, 3, 4, 5].map((score) => `<button class="star${score <= ui.draftRating ? " is-on" : ""}" type="button" data-action="set-rating" data-rating="${score}" aria-label="${score} star${score > 1 ? "s" : ""}">★</button>`).join("")}
        </div>
      </div>
      <label>Note<textarea name="message" required maxlength="600" placeholder="Be specific about what changed and what is next."></textarea></label>
      <button class="btn primary" type="submit">Save feedback</button>
    </form>
  `;
}

function renderView() {
  if (ui.view === "members" && isAdmin()) return renderMembers();
  if (ui.view === "member" && isAdmin()) return renderMemberDetail();
  if (ui.view === "projects") return renderProjects();
  if (ui.view === "project") return renderProjectDetail();
  if (ui.view === "feedback") return renderFeedbackPage();
  ui.view = "overview";
  return renderOverview();
}

function render() {
  const root = document.getElementById("app");
  const user = sessionUser();
  document.title = user ? `${titleFor(ui.view)} · CollabTrack` : "CollabTrack";
  root.innerHTML = user ? renderShell(renderView()) : renderLogin();
}

function titleFor(view) {
  if (view === "members" || view === "member") return "Members";
  if (view === "projects" || view === "project") return "Projects";
  if (view === "feedback") return "Feedback";
  return "Overview";
}

function showFormError(form, message) {
  let node = form.querySelector(".form-error");
  if (!node) {
    node = document.createElement("p");
    node.className = "form-error";
    form.prepend(node);
  }
  node.textContent = message;
}

async function signIn(email, password) {
  try {
    await api("/api/login", { method: "POST", body: { email, password } });
    ui.loginError = "";
    ui.loginEmail = "";
    ui.view = "overview";
    await refresh();
    render();
  } catch (error) {
    state = emptyState();
    ui.loginError = error.message;
    ui.loginEmail = email;
    render();
  }
}

async function reload(message) {
  await refresh();
  if (message) notify(message);
  else render();
}

function fail(error) {
  if (error.status === 401) {
    state = emptyState();
    ui.loginError = "Sign in to continue.";
    ui.view = "overview";
    render();
    return;
  }
  notify(error.message);
}

async function onClick(event) {
  const button = event.target.closest("[data-action]");
  if (!button || button.matches("select")) return;
  const action = button.dataset.action;
  if (action === "login-as") {
    signIn(button.dataset.email, button.dataset.password);
    return;
  }
  if (action === "toggle-auth-mode") {
    ui.authMode = ui.authMode === "register" ? "login" : "register";
    ui.loginError = "";
    render();
    return;
  }
  if (action === "toggle-password") {
    const wrap = button.closest(".password-wrap");
    const input = wrap?.querySelector("input[name='password']");
    if (!input) return;
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    button.textContent = showing ? "Show" : "Hide";
    button.setAttribute("aria-pressed", String(!showing));
    button.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    return;
  }
  if (action === "goto") {
    if (button.dataset.open === "member-form") ui.showMemberForm = true;
    if (button.dataset.open === "project-form") ui.showProjectForm = true;
    return goto(button.dataset.view);
  }
  if (action === "logout") {
    try { await api("/api/logout", { method: "POST" }); } catch { /* session is cleared locally either way */ }
    state = emptyState();
    ui.view = "overview";
    render();
    return;
  }
  if (action === "toggle-member-form") {
    ui.showMemberForm = !ui.showMemberForm;
    render();
    return;
  }
  if (action === "toggle-project-form") {
    ui.showProjectForm = !ui.showProjectForm;
    render();
    return;
  }
  if (action === "filter-projects") {
    ui.projectFilter = button.dataset.filter;
    render();
    return;
  }
  if (action === "open-project") return openProject(button.dataset.id);
  if (action === "open-member") return openMember(button.dataset.id);
  if (action === "set-rating") {
    ui.draftRating = Number(button.dataset.rating);
    button.closest("form")?.querySelectorAll("[data-action='set-rating']").forEach((star) => {
      star.classList.toggle("is-on", Number(star.dataset.rating) <= ui.draftRating);
    });
    return;
  }
  if (busy) return;
  try {
    busy = true;
    if (action === "reset-data") {
      if (!confirm("Replace the current workspace with the sample members, projects, and feedback?")) return;
      await api("/api/reset", { method: "POST" });
      ui.view = "overview";
      await reload("Sample workspace restored.");
      return;
    }
    if (action === "unassign") {
      const params = new URLSearchParams({ projectId: button.dataset.project, memberId: button.dataset.member });
      await api(`/api/assignments?${params}`, { method: "DELETE" });
      await reload("Assignment removed.");
      return;
    }
    if (action === "delete-member") {
      const person = getUser(button.dataset.id);
      if (!person || !confirm(`Remove ${person.name} and their assignments and feedback?`)) return;
      await api(`/api/members/${person.id}`, { method: "DELETE" });
      ui.view = "members";
      await reload(`${person.name} was removed.`);
      return;
    }
    if (action === "delete-project") {
      const project = getProject(button.dataset.id);
      if (!project || !confirm(`Delete ${project.name}? Assignments and feedback on it will be removed.`)) return;
      await api(`/api/projects/${project.id}`, { method: "DELETE" });
      ui.view = "projects";
      await reload(`${project.name} was deleted.`);
      return;
    }
    if (action === "delete-feedback") {
      await api(`/api/feedback/${button.dataset.id}`, { method: "DELETE" });
      await reload("Feedback deleted.");
    }
  } catch (error) {
    fail(error);
  } finally {
    busy = false;
  }
}

async function onSubmit(event) {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  if (busy) return;
  const data = new FormData(form);
  const kind = form.dataset.form;
  if (kind === "login") {
    signIn(String(data.get("email") || "").trim(), String(data.get("password") || ""));
    return;
  }
  if (kind === "register") {
  const body = {
    name: String(data.get("name") || "").trim(),
    title: String(data.get("title") || "").trim(),
    department: String(data.get("department") || "").trim(),
    email: String(data.get("email") || "").trim(),
    password: String(data.get("password") || ""),
    role: String(data.get("role") || "member"),
  };
  if (!body.name || !body.title || !body.department || !body.email || body.password.length < 4) {
    showFormError(form, "Fill in every field. Passwords need at least 4 characters.");
    return;
  }
  try {
    await api("/api/register", { method: "POST", body });
    ui.loginError = "";
    ui.loginEmail = "";
    ui.authMode = "login";
    ui.view = "overview";
    await refresh();
    notify("Account created.");
  } catch (error) {
    state = emptyState();
    ui.loginError = error.message;
    ui.loginEmail = body.email;
    render();
  }
  return;
}
    
  if (!isAdmin()) return;
  busy = true;
  try {
    if (kind === "add-member") {
      const body = {
        name: String(data.get("name") || "").trim(),
        email: String(data.get("email") || "").trim(),
        title: String(data.get("title") || "").trim(),
        department: String(data.get("department") || "").trim(),
        password: String(data.get("password") || ""),
      };
      if (!body.name || !body.email || !body.title || !body.department || body.password.length < 4) {
        showFormError(form, "Fill in every field. Passwords need at least 4 characters.");
        return;
      }
      await api("/api/members", { method: "POST", body });
      ui.showMemberForm = false;
      await reload(`${body.name} can sign in with ${body.email}.`);
      return;
    }
    if (kind === "edit-member") {
      const body = {
        name: String(data.get("name") || "").trim(),
        title: String(data.get("title") || "").trim(),
        department: String(data.get("department") || "").trim(),
        password: String(data.get("password") || ""),
      };
      if (!body.name || !body.title || !body.department || (body.password && body.password.length < 4)) {
        showFormError(form, "Name, title, and department are required. A new password needs at least 4 characters.");
        return;
      }
      await api(`/api/members/${data.get("id")}`, { method: "PATCH", body });
      await reload("Profile saved.");
      return;
    }
    if (kind === "add-project") {
      const body = {
        name: String(data.get("name") || "").trim(),
        description: String(data.get("description") || "").trim(),
        priority: String(data.get("priority") || "medium"),
        deadline: String(data.get("deadline") || ""),
        status: String(data.get("status") || "not-started"),
      };
      if (!body.name || !body.description || !body.deadline) {
        showFormError(form, "Name, description, and deadline are required.");
        return;
      }
      const created = await api("/api/projects", { method: "POST", body });
      ui.showProjectForm = false;
      ui.view = "project";
      ui.projectId = created.project.id;
      await reload(`${body.name} is ready. Assign a member next.`);
      return;
    }
    if (kind === "assign-member" || kind === "assign-project") {
      const body = { projectId: String(data.get("projectId") || ""), memberId: String(data.get("memberId") || "") };
      const result = await api("/api/assignments", { method: "POST", body });
      await reload(`${result.memberName} is now on ${result.projectName}.`);
      return;
    }
    if (kind === "edit-project") {
      const body = {
        name: String(data.get("name") || "").trim(),
        description: String(data.get("description") || "").trim(),
        priority: String(data.get("priority") || "medium"),
        deadline: String(data.get("deadline") || ""),
      };
      if (!body.name || !body.description || !body.deadline) {
        showFormError(form, "Name, description, and deadline are required.");
        return;
      }
      await api(`/api/projects/${data.get("id")}`, { method: "PATCH", body });
      await reload("Project details saved.");
      return;
    }
    if (kind === "add-feedback") {
      let projectId = String(data.get("projectId") || "");
      let memberId = String(data.get("memberId") || "");
      const pair = String(data.get("pair") || "");
      if (pair.includes("|")) [projectId, memberId] = pair.split("|");
      const message = String(data.get("message") || "").trim();
      if (!ui.draftRating) {
        showFormError(form, "Choose a rating from 1 to 5.");
        return;
      }
      if (!message) {
        showFormError(form, "Write a short note.");
        return;
      }
      const result = await api("/api/feedback", { method: "POST", body: { projectId, memberId, rating: ui.draftRating, message } });
      ui.draftRating = 0;
      await reload(`Feedback saved for ${result.memberName}.`);
    }
  } catch (error) {
    if (error.status === 401) fail(error);
    else showFormError(form, error.message);
  } finally {
    busy = false;
  }
}

async function onChange(event) {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  if (target.dataset.action !== "set-status" || !isAdmin() || busy) return;
  const project = getProject(target.dataset.id);
  if (!project) return;
  busy = true;
  try {
    await api(`/api/projects/${project.id}`, { method: "PATCH", body: { status: target.value } });
    await reload(`${project.name} is now ${statusLabel(target.value).toLowerCase()}.`);
  } catch (error) {
    fail(error);
  } finally {
    busy = false;
  }
}

function onInput(event) {
  const target = event.target;
  if (target.dataset.action === "set-progress") {
    const output = target.parentElement?.querySelector("output");
    if (output) output.textContent = `${target.value}%`;
    return;
  }
  if (target.dataset.action === "search-members" || target.dataset.action === "search-projects") {
    const key = target.dataset.action === "search-members" ? "memberQuery" : "projectQuery";
    ui[key] = target.value;
    const caret = target.selectionStart;
    render();
    const next = document.querySelector(`[data-action="${target.dataset.action}"]`);
    if (next) {
      next.focus();
      next.setSelectionRange(caret, caret);
    }
  }
}

async function onRangeCommit(event) {
  const target = event.target;
  if (target.dataset.action !== "set-progress" || !isAdmin() || busy) return;
  const project = getProject(target.dataset.id);
  if (!project) return;
  busy = true;
  try {
    await api(`/api/projects/${project.id}`, { method: "PATCH", body: { progress: Number(target.value) } });
    await reload(`${project.name} is ${target.value}% complete.`);
  } catch (error) {
    fail(error);
  } finally {
    busy = false;
  }
}

async function init() {
  const root = document.getElementById("app");
  root.addEventListener("click", (event) => { onClick(event); });
  root.addEventListener("submit", (event) => { onSubmit(event); });
  root.addEventListener("change", (event) => { onChange(event); });
  root.addEventListener("input", onInput);
  root.addEventListener("change", (event) => { onRangeCommit(event); });
  try {
    await refresh();
  } catch {
    state = emptyState();
  }
  render();
}

init();
