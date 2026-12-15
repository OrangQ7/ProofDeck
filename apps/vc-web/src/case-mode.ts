// Fix routing for this tab at page load. Demo and personal tabs never share an API client.
export const inDemo = typeof window !== "undefined" && window.location.pathname === "/demo";
