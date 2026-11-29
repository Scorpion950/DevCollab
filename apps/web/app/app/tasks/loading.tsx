export default function TasksLoading() {
  return (
    <div className="form-stack" aria-busy="true" aria-label="Loading tasks">
      <div className="skeleton" style={{ height: "3.5rem", width: "100%" }} />
      <div className="skeleton" style={{ height: "16rem", width: "100%" }} />
    </div>
  );
}
