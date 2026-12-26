/** The web version answers to the same names, with these besides. */
declare module 'react-native-web' {
  export * from 'react-native';
  export const unstable_createElement: (type: string, props: Record<string, unknown>, ...children: unknown[]) => React.ReactElement;
}
declare module 'react-dom/client' { export const createRoot: (element: HTMLElement) => { render: (page: React.ReactNode) => void } }
declare module '*.css';
declare module '*.png' { const url: string; export default url; }
