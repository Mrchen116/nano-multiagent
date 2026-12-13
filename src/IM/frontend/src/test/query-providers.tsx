import { QueryClient, QueryClientProvider, type DefaultOptions } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { createMemoryRouter, MemoryRouter, RouterProvider, type MemoryRouterProps } from "react-router-dom";

/** Each call gets a fresh cache. Tests can still select their own GC and mutation policy. */
export function createTestQueryClient({ queries, ...options }: DefaultOptions = {}) {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, ...queries }, ...options },
  });
}

export function withQueryClient(client: QueryClient, children: ReactNode) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function withMemoryRouter(client: QueryClient, children: ReactNode, options: Pick<MemoryRouterProps, "initialEntries"> = {}) {
  return withQueryClient(client, <MemoryRouter {...options}>{children}</MemoryRouter>);
}

export function withDataRouter(client: QueryClient, router: ComponentProps<typeof RouterProvider>["router"]) {
  return withQueryClient(client, <RouterProvider router={router} />);
}

/** Mount a component with a data router so its route blockers run in tests. */
export function withMemoryDataRouter(client: QueryClient, element: ReactNode, options: Pick<MemoryRouterProps, "initialEntries"> = {}) {
  return withDataRouter(client, createMemoryRouter([{path: "*", element}], options));
}
