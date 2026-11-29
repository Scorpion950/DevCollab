export default function AnalyticsLoading() {
  return (
    <div className="form-stack" aria-busy="true" aria-label="Loading analytics">
      <div className="skeleton" style={{ height: "4rem", width: "100%" }} />
      <div className="stat-grid">
        <div className="skeleton" style={{ height: "5.5rem" }} />
        <div className="skeleton" style={{ height: "5.5rem" }} />
        <div className="skeleton" style={{ height: "5.5rem" }} />
        <div className="skeleton" style={{ height: "5.5rem" }} />
      </div>
      <div className="skeleton" style={{ height: "16rem", width: "100%" }} />
    </div>
  );
}
