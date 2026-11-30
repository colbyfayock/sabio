import { HeadContent, Outlet, Scripts, createRootRoute } from '@tanstack/react-router';

export const Route = createRootRoute({
  head: () => ({
    meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'Sabio — owner administration' }],
    links: [{ rel: 'stylesheet', href: '/styles.css' }, { rel: 'icon', href: '/favicon.svg' }],
  }),
  component: () => <Outlet />,
  shellComponent: ({ children }) => (
    <html lang="en" data-theme="light">
      <head><HeadContent /></head>
      <body>{children}<Scripts /></body>
    </html>
  ),
});
