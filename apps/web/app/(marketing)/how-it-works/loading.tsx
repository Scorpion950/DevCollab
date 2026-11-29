export default function HowItWorksLoading() {
  return (
    <main className="frame" aria-busy="true" aria-label="Loading overview" style={{ paddingBlock: "3.5rem" }}>
      <div style={{ display: "grid", gap: "1.5rem" }}>
        <div className="skeleton" style={{ height: "1.1rem", width: "9rem" }} />
        <div className="skeleton" style={{ height: "3.75rem", width: "min(34rem, 90%)" }} />
        <div className="skeleton" style={{ height: "1.4rem", width: "min(28rem, 85%)" }} />
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(14rem, 1fr))",
            gap: "1rem",
            marginTop: "1rem",
          }}
        >
          <div className="skeleton" style={{ height: "10rem" }} />
          <div className="skeleton" style={{ height: "10rem" }} />
          <div className="skeleton" style={{ height: "10rem" }} />
        </div>
      </div>
    </main>
  );
}
