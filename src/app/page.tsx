import Link from "next/link";

export default function HomePage() {
  return (
    <main className="container">
      <div className="card">
        <h1>Twiggy Genie</h1>
        <p className="muted">
          Food ordering commerce API, MCP server, and web agent.
        </p>
        <div className="nav-links">
          <Link className="btn" href="/login">
            Log in
          </Link>
          <Link className="btn secondary" href="/signup">
            Sign up
          </Link>
          <Link className="btn secondary" href="/profile">
            Profile &amp; tokens
          </Link>
        </div>
      </div>
    </main>
  );
}
