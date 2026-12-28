import {Client} from "node-osc";

export class OscClient extends Client {
    async sendSafeSS(parameter: string, type: "float"|"boolean", value: number|boolean) {
        try {
            await this.send(`/avatar/parameters/VRCScaler/${parameter}`, { type, value });
            await this.send(`/avatar/parameters/VRCSizeShifter/${parameter}`, { type, value });
            return { success: true };
        } catch (error) {
            return { success: false, error };
        }
    }
    async sendSafe(parameter: string, type: "float"|"boolean", value: number|boolean) {
        try {
            await this.send(parameter, { type, value });
            return { success: true };
        } catch (error) {
            return { success: false, error };
        }
    }
}