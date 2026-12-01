export default function ModelSelector({ provider, onChange, status }) {
  return (
    <div
      className="model-choice"
      title={status?.provider === provider ? status.llm_status || `${provider === "groq" ? "Groq AI" : "Ollama local"} is ready.` : "Checking model availability…"}
    >
      <div className="model-choice-buttons" role="group" aria-label="Choose a model provider">
        <button
          type="button"
          className={provider === "groq" ? "selected" : ""}
          aria-pressed={provider === "groq"}
          onClick={() => onChange("groq")}
        >
          AI
        </button>
        <button
          type="button"
          className={provider === "ollama" ? "selected" : ""}
          aria-pressed={provider === "ollama"}
          onClick={() => onChange("ollama")}
        >
          Local
        </button>
      </div>
    </div>
  );
}
