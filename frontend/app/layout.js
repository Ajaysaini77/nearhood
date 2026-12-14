import "./globals.css";

export const metadata = {
  title: "Nearhood — Good things live nearby",
  description: "Discover trusted local vendors and services in your neighbourhood.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
