const messagesContainer = document.getElementById("chat-messages");
const userInput = document.getElementById("user-input");
const sendBtn = document.getElementById("send-btn");
const sessionIdInput = document.getElementById("session-id");
const userIdInput = document.getElementById("user-id");

console.log("App.js v2 loaded - Formatting updated");

// Server URL - Dynamically determined for Local vs Vercel
const API_URL =
  window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1"
    ? "http://localhost:3001/api/chat"
    : "/api/chat";

function formatWhatsApp(text) {
  if (!text) return "";

  // 1. Escape HTML
  let formatted = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  // 2. Code blocks: ```text```
  formatted = formatted.replace(/```([^`]+)```/g, "<pre><code>$1</code></pre>");

  // 3. Bold: *text*
  formatted = formatted.replace(/\*([^*]+)\*/g, "<b>$1</b>");

  // 4. Italic: _text_
  formatted = formatted.replace(/_([^_]+)_/g, "<i>$1</i>");

  // 5. Strikethrough: ~text~
  formatted = formatted.replace(/~([^~]+)~/g, "<del>$1</del>");

  // 6. Links
  formatted = formatted.replace(
    /(https?:\/\/[^\s]+)/g,
    '<a href="$1" target="_blank">$1</a>',
  );

  // 7. Newlines
  formatted = formatted.replace(/\n/g, "<br>");

  return formatted;
}

function addMessage(text, type) {
  const messageDiv = document.createElement("div");
  messageDiv.classList.add("message", type);

  const contentDiv = document.createElement("div");
  contentDiv.classList.add("content");

  // Use innerHTML with our formatter for assistant messages
  if (type === "assistant") {
    contentDiv.innerHTML = formatWhatsApp(text);
  } else {
    contentDiv.textContent = text;
  }

  messageDiv.appendChild(contentDiv);
  messagesContainer.appendChild(messageDiv);

  // Scroll to bottom
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

async function sendMessage() {
  const text = userInput.value.trim();
  if (!text) return;

  // Disable input
  userInput.value = "";
  userInput.disabled = true;
  sendBtn.disabled = true;

  addMessage(text, "user");

  // Add loading indicator
  const loadingId = "loading-" + Date.now();
  const loadingDiv = document.createElement("div");
  loadingDiv.classList.add("message", "assistant");
  loadingDiv.id = loadingId;
  loadingDiv.innerHTML = '<div class="content">...</div>';
  messagesContainer.appendChild(loadingDiv);
  messagesContainer.scrollTop = messagesContainer.scrollHeight;

  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: text,
        sessionId: sessionIdInput.value,
        userIdentifier: userIdInput.value,
      }),
    });

    // Remove loading indicator
    document.getElementById(loadingId).remove();

    if (!response.ok) {
      throw new Error(`Server Error: ${response.statusText}`);
    }

    const data = await response.json();
    addMessage(data.response, "assistant");
  } catch (error) {
    console.error("Error:", error);
    document.getElementById(loadingId)?.remove();
    addMessage(`Error: ${error.message}. Is the server running?`, "error");
  } finally {
    // Re-enable input
    userInput.disabled = false;
    sendBtn.disabled = false;
    userInput.focus();
  }
}

sendBtn.addEventListener("click", sendMessage);

userInput.addEventListener("keypress", (e) => {
  if (e.key === "Enter") {
    sendMessage();
  }
});
