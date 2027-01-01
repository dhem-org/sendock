import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { sidebar, site } from "./scripts/catalog.mjs";

export default defineConfig({
  site,
  // Keep Starlight's native tab parser beside its platform binding under Bun's isolated linker.
  vite: { ssr: { external: ["satteri"] } },
  publicDir: "./.generated",
  redirects: { "/": "/docs/" },
  integrations: [
    starlight({
      title: "Sendock",
      favicon: "/mark.svg",
      sidebar,
      components: {
        Header: "./src/components/Header.astro",
        PageTitle: "./src/components/Title.astro",
      },
      customCss: ["./src/style.css"],
      expressiveCode: { themes: ["github-dark", "github-dark"] },
    }),
  ],
});
