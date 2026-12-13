// Fetch from the page: WebKit can fail a worker's first offline WASM request.
export async function loadGeneratorWasm(): Promise<ArrayBuffer> {
  const response = await fetch('/wasm/cubiomes.wasm');
  if (!response.ok) throw new Error(`Could not load generator (${response.status}).`);
  return response.arrayBuffer();
}
