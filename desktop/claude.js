const form = document.querySelector("form");
const button = form.querySelector("button");
const status = document.getElementById("status");
const answer = document.getElementById("answer");

const folderList = document.getElementById("folders");
const folderError = document.getElementById("folder-error");

function showFolders({ folders, error = "" }) {
  folderError.textContent = error;
  if (!folders) return;
  folderList.replaceChildren(
    ...folders.map((folder) => {
      const row = document.createElement("li");
      const name = document.createElement("span");
      const remove = document.createElement("button");
      name.textContent = folder;
      remove.type = "button";
      remove.textContent = "Remove";
      remove.ariaLabel = `Remove ${folder}`;
      remove.addEventListener("click", async () => showFolders(await window.claude.removeFolder(folder)));
      row.append(name, remove);
      return row;
    }),
  );
  if (!folders.length) folderList.textContent = "None yet, so Claude can't open any files here.";
}

document
  .getElementById("add-folder")
  .addEventListener("click", async () => showFolders(await window.claude.addFolder()));
void window.claude.folders().then((folders) => showFolders({ folders }));

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  answer.textContent = "";
  status.className = "";
  status.textContent = "Claude is answering…";
  const { text, plan, error } = await window.claude
    .ask(document.getElementById("prompt").value)
    .catch((failure) => ({ error: failure.message }));
  button.disabled = false;
  status.className = error ? "error" : "";
  status.textContent = error ?? `Answered on this computer with ${plan}.`;
  answer.textContent = text ?? "";
});
