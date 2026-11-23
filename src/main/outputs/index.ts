// What the agent hands the user: artifacts and the artifact:// server (artifacts.ts), the images it shows (images/) and
// the pull request and document cards under a reply (chat-cards/). setup.ts wires the images and the cards into the app.
export { ARTIFACT_SCHEME, type ArtifactInput, ArtifactStore, kindLabel, serveArtifactRequest } from './artifacts';
export { describeImage, imagesByCall, resolveUserPath, SHOWN_PREFIX, storeImage } from './images/store';
