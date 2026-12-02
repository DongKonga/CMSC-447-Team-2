# ArcGIS Maps SDK for JavaScript Vite React 19 TSX template

📁 **[Click here to download this directory as a ZIP file](https://esri.github.io/jsapi-resources/zips/js-maps-sdk-react.zip)** 📁

This template demonstrates how to use the [ArcGIS Maps SDK for JavaScript](https://developers.arcgis.com/javascript/latest/) in a Vite React 19 TSX application.

## Get started

To quickly scaffold a new application using this template, run the following command in your terminal:

```bash
npx @arcgis/create -n my-arcgis-app -t react
```

This template uses the following packages:

- [`@arcgis/core`](https://www.npmjs.com/package/@arcgis/core)
- [`@arcgis/map-components`](https://www.npmjs.com/package/@arcgis/map-components)
- [`@arcgis/charts-components`](https://www.npmjs.com/package/@arcgis/charts-components)
- [`@esri/calcite-components`](https://www.npmjs.com/package/@esri/calcite-components)

## TypeScript

This template is configured to use TypeScript. If you prefer to use JavaScript, you can:

- Remove the `tsconfig.json` file
- Update the file extensions from `.tsx` to `.jsx`
- Remove the `vite.env.d.ts` file
- Remove the `typescript` dependency from `package.json`
- Remove the `@types/node`, `@types/react` and `@types/react-dom` dev dependencies from `package.json`

## Resources

See the [Get started with npm guide](https://developers.arcgis.com/javascript/latest/get-started/#use-arcgiscreate) for full instructions.

## INSTRUCTIONS

Start up Docker Desktop.
In a cmd terminal, run `docker compose up --build` to start up the backend.
    (Optional) Refer to `backend/README.md` for further backend commands.
In a separate cmd terminal, run `npm run dev` to run project.
    (Optional) Run with `-- --host` to expose and host over the network.
## TODO: Add more instructions if needed as project expands