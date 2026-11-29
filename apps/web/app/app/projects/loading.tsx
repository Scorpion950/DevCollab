export default function ProjectsLoading() {
  return (
    <div className="form-stack" aria-busy="true" aria-label="Loading projects">
      <div className="skeleton" style={{ height: "4rem", width: "100%" }} />
      <div className="stat-grid">
        <div className="skeleton" style={{ height: "9rem" }} />
        <div className="skeleton" style={{ height: "9rem" }} />
        <div className="skeleton" style={{ height: "9rem" }} />
      </div>
    </div>
  );
}
