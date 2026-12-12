import { GameObjects, Scene } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { EffectSim, TrailSim, eachParticle, eachQuad } from "../../effects/effect";
import { fxPlayer } from "../../effects/player";
import { useAnimationStore } from "./animation";

/**
 * Draws the animation's effect clips in the editor canvas while you are in pose mode
 * (the split view's pose side draws them itself). They sit above the pictures and under the bone handles.
 */
export class FxLayer {
    private normal: GameObjects.Graphics;
    private add: GameObjects.Graphics;

    constructor(scene: Scene) {
        this.normal = scene.add.graphics().setDepth(Bone.DEPTH - 2);
        this.add = scene
            .add.graphics()
            .setDepth(Bone.DEPTH - 1)
            .setBlendMode(1); // Phaser.BlendModes.ADD
    }

    update() {
        this.normal.clear();
        this.add.clear();
        if (Bone.mode !== "pose") return;
        for (const p of fxPlayer.at(useAnimationStore.getState().frame)) {
            const g = p.sim.def.blend === "add" ? this.add : this.normal;
            if (p.sim instanceof TrailSim) {
                eachQuad(p.sim, p.tint, (q) => {
                    g.fillStyle((q.r << 16) | (q.g << 8) | q.b, q.a);
                    g.fillPoints(
                        [0, 2, 4, 6].map((i) => ({ x: q.pts[i], y: q.pts[i + 1] })),
                        true,
                    );
                });
                continue;
            }
            if (!(p.sim instanceof EffectSim)) continue;
            const kind = p.sim.def.particle;
            eachParticle(p.sim, p.origin, p.tint, (v) => {
                g.fillStyle((v.r << 16) | (v.g << 8) | v.b, v.a);
                if (kind === "circle") {
                    g.fillCircle(v.x, v.y, v.size / 2);
                    return;
                }
                const hw = v.size / 2;
                const hh = kind === "square" ? hw : v.size / 8;
                const c = Math.cos(v.rot);
                const s = Math.sin(v.rot);
                const pt = (x: number, y: number) => ({
                    x: v.x + x * c - y * s,
                    y: v.y + x * s + y * c,
                });
                g.fillPoints([pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)], true);
            });
        }
    }

    destroy() {
        this.normal.destroy();
        this.add.destroy();
    }
}
