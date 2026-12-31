import {VRCSizeShifter} from "models/VRCSizeShifter";
import {parseArgs} from "util";

const { values: params } = parseArgs({
    options: {
        "osc-client-host": {
            type: "string",
            default: "127.0.0.1"
        },
        "osc-client-port": {
            type: "string",
            default: "9000"
        },
        "osc-server-host": {
            type: "string",
            default: "127.0.0.1"
        },
        "osc-server-port": {
            type: "string",
            default: "9001"
        }
    },
    strict: false,
});

const config = {
    client: { host: params["osc-client-host"], port: params["osc-client-port"] },
    server: { host: params["osc-server-host"], port: params["osc-server-port"] }
}
const vrcSizeShifter = new VRCSizeShifter(config);

export {vrcSizeShifter};