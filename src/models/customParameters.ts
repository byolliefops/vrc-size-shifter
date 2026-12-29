export class CustomParameter {
    state: boolean;
    name: string;
    rate: number;
    value: number = 0;
    autoReset: boolean = false;
    unit: 0|1;

    constructor(name: string, rate: number, unit: 0|1, state: boolean = true, autoReset: boolean = false) {
        this.name = name;
        this.rate = rate;
        this.unit = unit;
        this.state = state;
        this.autoReset = autoReset;
    }
}