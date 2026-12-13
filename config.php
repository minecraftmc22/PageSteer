<?php
/**
 * PageSteer 应用配置
 */

declare(strict_types=1);

return [
    'app_name'    => 'PageSteer',
    'app_sub'     => '通用设备驱动中心',
    'version'     => '1.2.3',

    // 数据目录（存放设备配置、自定义驱动、模板、设置）
    'data_dir'    => __DIR__ . '/data',
    'state_file'  => __DIR__ . '/data/state.json',

    // 单个自定义驱动代码上限（字节）
    'max_driver_size' => 60000,

    // 是否开启调试（生产环境建议 false）
    'debug'       => true,
];
