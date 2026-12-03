export default function ProjectIdeLoading() {
  return (
    <div className="form-stack" aria-busy="true" aria-label="Loading Browser IDE">
      <div className="skeleton" style={{ height: "4rem", width: "100%" }} />
      <div className="skeleton" style={{ height: "2.75rem", width: "100%" }} />
      <div className="skeleton" style={{ height: "68vh", minHeight: "24rem", width: "100%" }} />
    </div>
  );
}
