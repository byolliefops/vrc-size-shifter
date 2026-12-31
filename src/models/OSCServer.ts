import {Server} from "node-osc";

type ReceiverEventHandler = (data: string|number|boolean) => void;

class Receiver {
    address: string|string[];
    action: ReceiverEventHandler;

    constructor(address: string|string[], action: ReceiverEventHandler) {
        this.address = address;
        this.action = action;
    }
}

export class OSCServer {
    server: Server | undefined;
    receivers: Receiver[] = [];

    constructor(host: string, port: number, onReady: Function) {
        const OSCServer = new Server(port, host);

        OSCServer.on('listening', () => onReady());
        OSCServer.on('error', () => this.server?.close());
        OSCServer.on('message', (msg: [string, string|number|boolean]) => {
            const [msgAddress, msgValue] = msg;
            const receiver = this.findReceiver(msgAddress)

            if (receiver) {
                receiver.action(msgValue);
            }
        })

        this.server = OSCServer;
    }

    findReceiver(address: string): Receiver|undefined {
        return this.receivers.find((receiver) => receiver.address.includes(address));
    }

    removeReceiver(address: string): void {
        this.receivers = this.receivers.filter((receiver) => !receiver.address.includes(address));
    }

    addReceiver(address: string|string[], eventHandler: ReceiverEventHandler) {
        const receiver = new Receiver(address, eventHandler);
        this.receivers = [...this.receivers, receiver]
    }
}