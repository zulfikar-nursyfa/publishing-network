<?php
/**
 * Plugin Name: Editorial Image Layout
 * Description: Responsive featured image and typography fixes for the affected network themes.
 * Version: 1.0.0
 */
defined( 'ABSPATH' ) || exit;

// Only activate the stylesheet on the theme it was checked against. Football Match Brief
// uses the same theme directory as Capital & Impact but different templates.
add_action( 'wp_enqueue_scripts', static function () {
    $theme = get_stylesheet();
    $host  = preg_replace( '/^www\./', '', strtolower( wp_parse_url( home_url(), PHP_URL_HOST ) ) );
    $styles = array(
        'dalil-al-nabd'   => 'cardiology',
        'tafasilalaila'   => 'family',
        'tafasilhaalyawm' => 'fashion',
        'lifeinherwords'  => 'fashion',
        'safra'           => 'football',
    );
    if ( 'business-and-investment' === $theme ) {
        if ( 'capitalandimpact.com' === $host ) {
            $styles[ $theme ] = 'capital';
        } elseif ( in_array( $host, array( 'staging2.footballmatchbrief.com', 'footballmatchbrief.com' ), true ) ) {
            $styles[ $theme ] = 'football';
        }
    }
    if ( isset( $styles[ $theme ] ) ) {
        wp_enqueue_style( 'pn-editorial-layout', plugins_url( $styles[ $theme ] . '.css', __FILE__ ), array(), '1.0.0' );
    }
}, 100 );

// CSS cannot reveal faces already cut out of a generated thumbnail. Keep WordPress responsive srcsets.
add_filter( 'post_thumbnail_size', static function ( $size ) {
    if ( is_admin() || ! in_array( $size, array( 'ccedition-hero', 'ccedition-card' ), true ) ||
        ! in_array( get_stylesheet(), array( 'tafasilalaila', 'tafasilhaalyawm', 'lifeinherwords' ), true ) ) {
        return $size;
    }
    $sizes = wp_get_registered_image_subsizes();
    return empty( $sizes[ $size ]['crop'] ) ? $size : 'full';
} );
