import { useRef } from "react";
import { IRefPhaserGame, PhaserGame } from "./PhaserGame";
import "./App.css";
import Tab from "./components/tab/Tab";
import Inspector from "./components/tab/Inspector";
import Timeline from "./components/timelines/Timeline";
import PreviewPanel from "./components/preview/PreviewPanel";
import EffectDesigner from "./components/effects/EffectDesigner";

function App() {
    //  References to the PhaserGame component (game and scene are exposed)
    const phaserRef = useRef<IRefPhaserGame | null>(null);
    return (
        <div id="app">
            <PhaserGame ref={phaserRef} />
            <div>
                <Tab />
                <PreviewPanel />
                <Inspector />
                <Timeline />
                <EffectDesigner />
            </div>
        </div>
    );
}

export default App;

