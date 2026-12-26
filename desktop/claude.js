const form = document.querySelector("form");
const button = document.querySelector("button");
const status = document.getElementById("status");
const answer = document.getElementById("answer");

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
  status.textContent = error ?? `Answered on this computer with your ${plan} plan.`;
  answer.textContent = text ?? "";
});
