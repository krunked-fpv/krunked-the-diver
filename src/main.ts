import "./ui/styles.css";
import { GameApp } from "./app/gameApp.js";

const root = document.getElementById("app");
if (root) {
  new GameApp(root, Boolean(import.meta.env.DEV));
}
